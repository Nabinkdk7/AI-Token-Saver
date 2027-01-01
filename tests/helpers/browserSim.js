'use strict';
/**
 * Multi-context browser simulation for end-to-end tests.
 * Runs the real MV3 background worker (background.js + platformRegistry.js),
 * real content-script bundles (bootContentPage) and real popup.html/popup.js in
 * separate vm contexts, connected by:
 *   - one shared chrome.storage.local backend with proper onChanged broadcasts
 *   - chrome.runtime.sendMessage (content/popup -> background)
 *   - chrome.tabs.sendMessage (background/popup -> content tab)
 *   - chrome.tabs lifecycle events (onUpdated, onActivated, onRemoved, onReplaced)
 *   - chrome.action per-tab icon / badge / tooltip recording
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { SRC } = require('./loadExtension');
const { FakeDocument, mountHtmlIntoDocument } = require('./fakeDom');
const {
  PLATFORM_SCENARIOS,
  createSharedStorageHub,
  defaultSettings,
  bootContentPage
} = require('./pageHarness');

function mkEvent() {
  const arr = [];
  return {
    _listeners: arr,
    listeners: arr,
    addListener(fn) { if (!arr.includes(fn)) arr.push(fn); },
    removeListener(fn) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); },
    hasListener(fn) { return arr.includes(fn); }
  };
}

function scenarioForUrl(url) {
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch (e) { return PLATFORM_SCENARIOS[0]; }
  return PLATFORM_SCENARIOS.find((s) => {
    try { return new URL(s.url).hostname.toLowerCase() === host; } catch (e) { return false; }
  }) || (host.endsWith('perplexity.ai') ? PLATFORM_SCENARIOS.find((s) => s.id === 'perplexity') : PLATFORM_SCENARIOS[0]);
}

function createBrowserSim(initialStore) {
  const hub = createSharedStorageHub(Object.assign({
    'ats.settings': defaultSettings(),
    'ats.events': []
  }, initialStore || {}));

  const tabs = new Map(); // tabId -> { id, url, active, contentPage, contentAlive }
  let nextTabId = 1;
  let bgChrome = null;
  let bgSandbox = null;

  function publicTab(rec) {
    return rec ? { id: rec.id, url: rec.url, active: rec.active, status: 'complete' } : undefined;
  }

  function tabList() { return Array.from(tabs.values()).map(publicTab); }

  function deliverToContent(tabId, msg) {
    const rec = tabs.get(tabId);
    if (!rec || !rec.contentAlive || !rec.contentPage) {
      return { failed: true, error: 'Could not establish connection. Receiving end does not exist.' };
    }
    const chromeObj = rec.contentPage.chrome;
    const listeners = chromeObj.runtime.onMessage._listeners || [];
    let response;
    let responded = false;
    for (const fn of listeners.slice()) {
      fn(msg, { tab: { id: tabId, url: rec.url }, url: rec.contentPage.location.href, origin: rec.contentPage.location.origin }, (r) => {
        response = r;
        responded = true;
      });
    }
    if (!responded) {
      return { failed: true, error: 'The message port closed before a response was received.' };
    }
    return { failed: false, response };
  }

  function makeTabsApi(hostChrome) {
    const events = {
      onUpdated: mkEvent(),
      onActivated: mkEvent(),
      onRemoved: mkEvent(),
      onReplaced: mkEvent()
    };
    return {
      events,
      api: {
        onUpdated: events.onUpdated,
        onActivated: events.onActivated,
        onRemoved: events.onRemoved,
        onReplaced: events.onReplaced,
        query(q, cb) {
          let list = tabList();
          if (q && q.active) list = list.filter((t) => t.active);
          cb(list);
        },
        get(tabId, cb) { cb(publicTab(tabs.get(tabId))); },
        create(opts, cb) {
          const rec = sim.createTab(opts && opts.url ? opts.url : 'about:blank', { active: !opts || opts.active !== false });
          if (cb) cb(publicTab(rec));
        },
        sendMessage(tabId, msg, cb) {
          const out = deliverToContent(tabId, msg);
          if (out.failed) {
            hostChrome.runtime.lastError = { message: out.error };
            try { if (cb) cb(undefined); } finally { hostChrome.runtime.lastError = null; }
          } else {
            if (cb) cb(out.response);
          }
        }
      }
    };
  }

  function runBgScript(fileRel, sandbox) {
    const code = fs.readFileSync(path.join(SRC, fileRel), 'utf8');
    vm.runInContext(code, sandbox, { filename: fileRel });
  }

  function bootBackgroundWorker() {
    if (bgChrome) {
      // Terminate previous worker: detach its storage/runtime listeners and timers.
      (bgChrome.storage.onChanged._listeners || []).length = 0;
      if (bgChrome.runtime.onMessage) (bgChrome.runtime.onMessage._listeners || []).length = 0;
      if (bgTabsEvents) {
        bgTabsEvents.onUpdated._listeners.length = 0;
        bgTabsEvents.onActivated._listeners.length = 0;
        bgTabsEvents.onRemoved._listeners.length = 0;
        bgTabsEvents.onReplaced._listeners.length = 0;
      }
    }

    bgChrome = hub.makeChrome();
    bgChrome.runtime.onInstalled = mkEvent();
    bgChrome.runtime.onStartup = mkEvent();
    bgChrome.runtime.getURL = (p) => 'chrome-extension://ats-e2e/' + p;

    const actionByTab = {};
    const actionDefault = {};
    const actionCalls = [];
    function record(kind, details, cb) {
      actionCalls.push({ kind, details });
      if (details && details.tabId !== undefined && details.tabId !== null) {
        actionByTab[details.tabId] = actionByTab[details.tabId] || {};
        const entry = actionByTab[details.tabId];
        if (kind === 'setIcon') entry.icon = details.path;
        if (kind === 'setBadgeText') entry.badge = details.text;
        if (kind === 'setBadgeBackgroundColor') entry.badgeColor = details.color;
        if (kind === 'setTitle') entry.title = details.title;
      } else {
        if (kind === 'setIcon') actionDefault.icon = details.path;
        if (kind === 'setBadgeText') actionDefault.badge = details.text;
        if (kind === 'setTitle') actionDefault.title = details.title;
      }
      if (cb) cb();
    }
    bgChrome.action = {
      byTab: actionByTab,
      defaultEntry: actionDefault,
      calls: actionCalls,
      setIcon(d, cb) { record('setIcon', d, cb); },
      setBadgeText(d, cb) { record('setBadgeText', d, cb); },
      setBadgeBackgroundColor(d, cb) { record('setBadgeBackgroundColor', d, cb); },
      setTitle(d, cb) { record('setTitle', d, cb); }
    };

    const made = makeTabsApi(bgChrome);
    bgTabsEvents = made.events;
    bgChrome.tabs = made.api;
    bgTabsApi = made.api;

    bgSandbox = {
      console,
      chrome: bgChrome,
      self: null,
      URL,
      Date,
      Math,
      JSON,
      Promise,
      setTimeout,
      clearTimeout,
      importScripts(...urls) {
        for (const u of urls) {
          let rel = String(u).replace(/^chrome-extension:\/\/[^/]+\//, '');
          rel = rel.replace(/^(\.\.\/)+/, '');
          if (rel.startsWith('src/')) rel = rel.slice(4);
          runBgScript(rel, bgSandbox);
        }
      }
    };
    bgSandbox.self = bgSandbox;
    bgSandbox.window = bgSandbox;
    vm.createContext(bgSandbox);

    // platformRegistry.js is loaded via importScripts inside background.js.
    runBgScript('background/background.js', bgSandbox);
    return bgSandbox;
  }

  let bgTabsEvents = null;
  let bgTabsApi = null;

  function sendRuntimeToBg(msg, sender) {
    const listeners = (bgChrome.runtime.onMessage && (bgChrome.runtime.onMessage._listeners || bgChrome.runtime.onMessage.listeners)) || [];
    let response;
    for (const fn of listeners.slice()) {
      fn(msg, sender || {}, (r) => { response = r; });
    }
    return response;
  }

  const sim = {
    hub,
    tabs,
    get bgSandbox() { return bgSandbox; },
    get bgChrome() { return bgChrome; },

    startBrowser() {
      bootBackgroundWorker();
      return bgSandbox;
    },

    restartBrowser() {
      // Simulate browser restart with persistent local storage kept intact.
      for (const rec of tabs.values()) {
        if (rec.contentPage) {
          try { rec.contentPage.fireWindowEvent('pagehide'); } catch (e) { /* ignore */ }
        }
        rec.contentPage = null;
        rec.contentAlive = false;
      }
      bootBackgroundWorker();
      bgChrome.runtime.onStartup._listeners.slice().forEach((fn) => fn());
    },

    restartServiceWorker() {
      bootBackgroundWorker();
      bgChrome.runtime.onStartup._listeners.slice().forEach((fn) => fn());
    },

    createTab(url, opts) {
      opts = opts || {};
      const id = opts.id || nextTabId++;
      if (id >= nextTabId) nextTabId = id + 1;
      const active = opts.active !== false;
      if (active) for (const r of tabs.values()) r.active = false;
      const rec = { id, url, active, contentPage: null, contentAlive: false };
      tabs.set(id, rec);
      if (active && bgTabsEvents) {
        bgTabsEvents.onActivated._listeners.slice().forEach((fn) => fn({ tabId: id, windowId: 1 }));
      }
      return rec;
    },

    getActiveTab() {
      for (const r of tabs.values()) if (r.active) return r;
      return null;
    },

    activateTab(tabId) {
      for (const r of tabs.values()) r.active = (r.id === tabId);
      if (bgTabsEvents) {
        bgTabsEvents.onActivated._listeners.slice().forEach((fn) => fn({ tabId, windowId: 1 }));
      }
    },

    attachContent(tabId, opts) {
      opts = opts || {};
      const rec = tabs.get(tabId);
      if (!rec) throw new Error('Unknown tab ' + tabId);
      const url = opts.url || rec.url;
      const scenario = opts.scenario || scenarioForUrl(url);
      let pageRef = null;
      const page = bootContentPage(Object.assign({}, opts, {
        hub,
        url,
        tabId,
        scenario,
        runtimeSendMessage(msg, cb) {
          const sender = {
            tab: { id: tabId, url: pageRef ? pageRef.location.href : url },
            url: pageRef ? pageRef.location.href : url,
            origin: pageRef ? pageRef.location.origin : undefined
          };
          const resp = sendRuntimeToBg(msg, sender);
          if (typeof cb === 'function') cb(resp === undefined ? { ok: true } : resp);
        }
      }));
      pageRef = page;
      rec.contentPage = page;
      rec.contentAlive = true;
      rec.url = page.location.href;
      return page;
    },

    // Full navigation / reload of a tab.
    navigate(tabId, url, opts) {
      opts = opts || {};
      const rec = tabs.get(tabId);
      if (!rec) throw new Error('Unknown tab ' + tabId);
      if (rec.contentPage) {
        try { rec.contentPage.fireWindowEvent('pagehide'); } catch (e) { /* ignore */ }
      }
      rec.contentPage = null;
      rec.contentAlive = false;
      rec.url = url;
      if (bgTabsEvents) {
        bgTabsEvents.onUpdated._listeners.slice().forEach((fn) => fn(tabId, { status: 'loading', url }, publicTab(rec)));
      }
      if (opts.injectContent !== false) {
        sim.attachContent(tabId, Object.assign({}, opts, { url }));
      }
      if (bgTabsEvents) {
        bgTabsEvents.onUpdated._listeners.slice().forEach((fn) => fn(tabId, { status: 'complete' }, publicTab(rec)));
      }
      return rec.contentPage;
    },

    closeTab(tabId) {
      const rec = tabs.get(tabId);
      if (!rec) return;
      if (rec.contentPage) {
        try { rec.contentPage.fireWindowEvent('pagehide'); } catch (e) { /* ignore */ }
      }
      tabs.delete(tabId);
      if (bgTabsEvents) {
        bgTabsEvents.onRemoved._listeners.slice().forEach((fn) => fn(tabId, { windowId: 1, isWindowClosing: false }));
      }
    },

    sendTabMessage(tabId, msg) {
      return deliverToContent(tabId, msg);
    },

    iconStateOf(tabId) {
      const entry = (bgChrome.action.byTab && bgChrome.action.byTab[tabId]) || {};
      const iconObj = entry.icon || {};
      const p16 = typeof iconObj === 'string' ? iconObj : (iconObj[16] || iconObj['16'] || '');
      let iconState = 'none';
      if (p16.includes('/active/')) iconState = 'active';
      else if (p16.includes('/disabled/')) iconState = 'disabled';
      else if (p16.includes('/error/')) iconState = 'error';
      else if (p16.includes('/unsupported/')) iconState = 'unsupported';
      return {
        iconState,
        iconPath: p16,
        badge: entry.badge === undefined ? null : entry.badge,
        badgeColor: entry.badgeColor,
        title: entry.title
      };
    },

    openPopupForActiveTab(opts) {
      opts = opts || {};
      const active = sim.getActiveTab();
      const chrome = hub.makeChrome();
      const tabApiMade = makeTabsApi(chrome);
      chrome.tabs = tabApiMade.api;
      chrome.runtime.getURL = (p) => 'chrome-extension://ats-e2e/' + p;
      chrome.tabs.create = (info, cb) => {
        const t = sim.createTab(info.url, { active: true });
        if (cb) cb(publicTab(t));
      };
      const clipboard = [];
      const scriptCalls = [];
      chrome.scripting = {
        executeScript(details, cb) {
          scriptCalls.push(details);
          setTimeout(() => {
            const rec = details.target && tabs.get(details.target.tabId);
            const targetDoc = (rec && rec.contentPage) ? rec.contentPage.doc : (opts.scanDoc || new FakeDocument());
            if (opts.denyScripting) {
              chrome.runtime.lastError = { message: 'Cannot access contents of the page' };
              try { cb(undefined); } finally { chrome.runtime.lastError = null; }
              return;
            }
            const res = vm.runInNewContext('(' + details.func.toString() + ')()', { document: targetDoc, window: {} });
            cb([{ result: res }]);
          }, 0);
        }
      };

      const doc = new FakeDocument();
      const popupHtmlPath = path.join(SRC, 'popup/popup.html');
      mountHtmlIntoDocument(doc, fs.readFileSync(popupHtmlPath, 'utf8'));

      const sandbox = {
        console: { log() {}, warn() {}, error() {} },
        chrome,
        document: doc,
        navigator: { clipboard: { writeText(t) { clipboard.push(String(t)); return Promise.resolve(); } } },
        URL, Date, Math, JSON, Promise, setTimeout, clearTimeout
      };
      sandbox.window = sandbox;
      vm.createContext(sandbox);

      const html = fs.readFileSync(popupHtmlPath, 'utf8');
      const re = /<script\s+src="([^"]+)"><\/script>/g;
      let m;
      while ((m = re.exec(html)) !== null) {
        const abs = path.resolve(path.dirname(popupHtmlPath), m[1]);
        vm.runInContext(fs.readFileSync(abs, 'utf8'), sandbox, { filename: m[1] });
      }
      void active;
      return {
        chrome, doc, sandbox, clipboard, scriptCalls,
        $(id) { return doc.getElementById(id); },
        click(id) { doc.getElementById(id).click(); },
        sleep(ms) { return new Promise((r) => setTimeout(r, ms || 0)); }
      };
    }
  };

  return sim;
}

module.exports = { createBrowserSim, PLATFORM_SCENARIOS };
