'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createChromeMock } = require('./helpers/loadExtension');

const ROOT = path.join(__dirname, '..');

function loadBackgroundRich(opts) {
  opts = opts || {};
  const chrome = createChromeMock(opts.store || {});
  const tabsById = {};
  (opts.tabs || []).forEach((t) => { tabsById[t.id] = Object.assign({}, t); });
  const responders = Object.assign({}, opts.responders || {});

  chrome.tabs.query = function (q, cb) {
    const all = Object.values(tabsById);
    if (q && q.active) {
      const active = all.filter((t) => t.active);
      cb(active.length ? active : (all[0] ? [all[0]] : []));
      return;
    }
    cb(all);
  };
  chrome.tabs.get = function (tabId, cb) { cb(tabsById[tabId] || null); };
  chrome.tabs.sendMessage = function (tabId, msg, cb) {
    const r = responders[tabId];
    if (!r) {
      chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
      cb(undefined);
      chrome.runtime.lastError = null;
      return;
    }
    const out = typeof r === 'function' ? r(msg, tabId) : r;
    if (out === '__THROW__') {
      chrome.runtime.lastError = { message: 'Connection error' };
      cb(undefined);
      chrome.runtime.lastError = null;
      return;
    }
    cb(out);
  };

  const ctx = vm.createContext({
    chrome,
    console,
    URL,
    setTimeout,
    clearTimeout,
    importScripts() {
      const code = fs.readFileSync(path.join(ROOT, 'src', 'adapters', 'platformRegistry.js'), 'utf8');
      vm.runInContext(code, ctx, { filename: 'platformRegistry.js' });
    }
  });

  const bgCode = fs.readFileSync(path.join(ROOT, 'src', 'background', 'background.js'), 'utf8');
  vm.runInContext(bgCode, ctx, { filename: 'background.js' });

  function deliver(type, msg, sender) {
    let resp;
    for (const fn of chrome.runtime.onMessage.listeners) {
      fn(msg, sender || {}, (r) => { resp = r; });
    }
    return resp;
  }

  return {
    chrome,
    tabsById,
    responders,
    deliver,
    bg: ctx.__ATS_BG_TEST__,
    fireUpdated: (tabId, changeInfo) => chrome.tabs.onUpdated.fire(tabId, changeInfo, tabsById[tabId]),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms))
  };
}

function iconPath(t) {
  if (!t || !t.icon) return '';
  if (typeof t.icon === 'string') return t.icon;
  return String(t.icon['16'] || t.icon[16] || JSON.stringify(t.icon));
}

const ACTIVE_CS = {
  ok: true, state: 'active', enabled: true, inputFound: true,
  platform: 'chatgpt', platformName: 'ChatGPT', integrationStatus: 'ready',
  mode: 'auto', autoSuggest: true, autoActive: true, editorType: 'contenteditable', confidence: 'high', lastError: null
};

test('icon states: Active shows ON (active icon), Disabled shows OFF (disabled icon), Unsupported shows neutral empty badge', () => {
  const { chrome } = loadBackgroundRich({
    tabs: [
      { id: 1, url: 'https://chatgpt.com/', active: true },
      { id: 2, url: 'https://example.com/', active: false }
    ],
    responders: { 1: Object.assign({}, ACTIVE_CS) }
  });

  // Fire tab updates to trigger status refresh per tab.
  chrome.tabs.onUpdated.fire(1, { status: 'complete' }, { id: 1, url: 'https://chatgpt.com/' });
  chrome.tabs.onUpdated.fire(2, { status: 'complete' }, { id: 2, url: 'https://example.com/' });

  const t1 = chrome.action.getTab(1);
  assert.equal(t1.badge, 'ON');
  assert.ok(t1.icon['16'].includes('icons/active/') || t1.icon.includes('icons/active/'));
  assert.ok(String(t1.title).includes('ON'));
  assert.equal(t1.badgeColor, '#16a34a');

  const t2 = chrome.action.getTab(2);
  assert.equal(t2.badge, '', 'unsupported site NEVER shows ON badge');
  assert.ok(iconPath(t2).includes('icons/unsupported/'));
});

test('master switch OFF via storage change flips ALL tabs to OFF, re-enabling restores only ready supported tabs to ON', () => {
  const { chrome } = loadBackgroundRich({
    store: { 'ats.settings': { enabled: true, mode: 'both', autoDebounceMs: 900 } },
    tabs: [
      { id: 10, url: 'https://claude.ai/', active: true },
      { id: 20, url: 'https://claude.ai/no-editor', active: false },
      { id: 30, url: 'https://www.google.com/', active: false }
    ],
    responders: {
      10: Object.assign({}, ACTIVE_CS, { platform: 'claude', platformName: 'Claude' }),
      20: { ok: true, state: 'warning', enabled: true, inputFound: false, platform: 'claude', platformName: 'Claude', lastError: null }
    }
  });

  chrome.tabs.onUpdated.fire(10, { status: 'complete' }, { id: 10, url: 'https://claude.ai/' });
  chrome.tabs.onUpdated.fire(20, { status: 'complete' }, { id: 20, url: 'https://claude.ai/no-editor' });
  chrome.tabs.onUpdated.fire(30, { status: 'complete' }, { id: 30, url: 'https://www.google.com/' });

  assert.equal(chrome.action.getTab(10).badge, 'ON');
  assert.equal(chrome.action.getTab(20).badge, '!', 'missing editor on enabled supported site -> ! warning');
  assert.ok(iconPath(chrome.action.getTab(20)).includes('icons/error/'));
  assert.equal(chrome.action.getTab(30).badge, '');

  // Toggle master switch OFF through chrome.storage (emits Chrome-shaped onChanged).
  chrome.storage.local.set({ 'ats.settings': { enabled: false, mode: 'both', autoDebounceMs: 900 } });
  assert.equal(chrome.action.getTab(10).badge, 'OFF');
  assert.equal(chrome.action.getTab(20).badge, 'OFF');
  assert.equal(chrome.action.getTab(30).badge, 'OFF');
  for (const id of [10, 20, 30]) {
    assert.ok(iconPath(chrome.action.getTab(id)).includes('icons/disabled/'));
  }

  // Turn master switch back ON: tab 10 ready -> ON, tab 20 still missing editor -> !, tab 30 still neutral.
  chrome.storage.local.set({ 'ats.settings': { enabled: true, mode: 'both', autoDebounceMs: 900 } });
  assert.equal(chrome.action.getTab(10).badge, 'ON');
  assert.equal(chrome.action.getTab(20).badge, '!');
  assert.equal(chrome.action.getTab(30).badge, '');
});

test('unreachable content script on supported URL shows error ! badge and bounded retry recovers when script becomes ready', async () => {
  let up = false;
  const h = loadBackgroundRich({
    tabs: [{ id: 5, url: 'https://chatgpt.com/', active: true }],
    responders: {
      5: () => {
        if (!up) return '__THROW__';
        return ACTIVE_CS;
      }
    }
  });

  h.chrome.tabs.onUpdated.fire(5, { status: 'complete' }, { id: 5, url: 'https://chatgpt.com/' });
  // During initial retry window icon is neutral starting; after retry without response -> error !.
  await h.sleep(450);
  assert.equal(h.chrome.action.getTab(5).badge, '!', 'unreachable script -> ! badge');
  assert.ok(iconPath(h.chrome.action.getTab(5)).includes('icons/error/'));

  // Simulate content script becoming reachable (after tab reload) + tab complete event.
  up = true;
  h.chrome.tabs.onUpdated.fire(5, { status: 'complete' }, { id: 5, url: 'https://chatgpt.com/' });
  assert.equal(h.chrome.action.getTab(5).badge, 'ON');
});

test('ats.statusReport updates per-tab icon without affecting other tabs (multi-tab isolation)', () => {
  const h = loadBackgroundRich({
    tabs: [
      { id: 1, url: 'https://chatgpt.com/', active: true },
      { id: 2, url: 'https://perplexity.ai/', active: false }
    ],
    responders: {
      1: Object.assign({}, ACTIVE_CS),
      2: Object.assign({}, ACTIVE_CS, { platform: 'perplexity', platformName: 'Perplexity' })
    }
  });
  h.chrome.tabs.onUpdated.fire(1, { status: 'complete' }, { id: 1, url: 'https://chatgpt.com/' });
  h.chrome.tabs.onUpdated.fire(2, { status: 'complete' }, { id: 2, url: 'https://perplexity.ai/' });
  assert.equal(h.chrome.action.getTab(1).badge, 'ON');
  assert.equal(h.chrome.action.getTab(2).badge, 'ON');

  // Tab 1 loses its editor -> warning ! on tab 1 only; tab 2 stays ON.
  h.deliver(null, { type: 'ats.statusReport', status: { state: 'warning', inputFound: false, enabled: true, url: 'https://chatgpt.com/' } }, { tab: { id: 1 }, url: 'https://chatgpt.com/' });
  assert.equal(h.chrome.action.getTab(1).badge, '!');
  assert.equal(h.chrome.action.getTab(2).badge, 'ON');

  // Tab 1 recovers via status report.
  h.deliver(null, { type: 'ats.statusReport', status: Object.assign({}, ACTIVE_CS, { url: 'https://chatgpt.com/' }) }, { tab: { id: 1 }, url: 'https://chatgpt.com/' });
  assert.equal(h.chrome.action.getTab(1).badge, 'ON');

  // Tab 2 navigates away to unsupported site -> neutral icon & empty badge; tab 1 untouched.
  h.tabsById[2].url = 'https://example.com/';
  h.chrome.tabs.onUpdated.fire(2, { url: 'https://example.com/', status: 'complete' }, h.tabsById[2]);
  assert.equal(h.chrome.action.getTab(2).badge, '');
  assert.ok(iconPath(h.chrome.action.getTab(2)).includes('icons/unsupported/'));
  assert.equal(h.chrome.action.getTab(1).badge, 'ON');

  // Removing tab 1 cleans its state without affecting tab 2.
  h.chrome.tabs.onRemoved.fire(1);
  assert.equal(h.bg.getTabStates()[1], undefined);
  assert.equal(h.chrome.action.getTab(2).badge, '');
});

test('non-injected DeepSeek URLs and critical adapter errors never show ON', () => {
  const h = loadBackgroundRich({
    tabs: [
      { id: 1, url: 'https://www.deepseek.com/', active: true },
      { id: 2, url: 'https://chat.deepseek.com/', active: false }
    ],
    responders: {
      2: { ok: true, state: 'error', enabled: true, inputFound: false, lastError: 'Adapter write pipeline failed', reason: 'Adapter write pipeline failed' }
    }
  });
  h.chrome.tabs.onUpdated.fire(1, { status: 'complete' }, { id: 1, url: 'https://www.deepseek.com/' });
  h.chrome.tabs.onUpdated.fire(2, { status: 'complete' }, { id: 2, url: 'https://chat.deepseek.com/' });

  const ds = h.bg.getTabStates()[1];
  assert.equal(ds.platform, 'deepseek', 'family host recognized for label');
  assert.equal(ds.badge, '', 'www.deepseek.com is not auto-injected -> no ON');
  assert.ok(iconPath(h.chrome.action.getTab(1)).includes('icons/unsupported/'));

  const err = h.chrome.action.getTab(2);
  assert.equal(err.badge, '!');
  assert.ok(iconPath(err).includes('icons/error/'));
});

test('ats.getStatusForTab and ats.getPlatformCatalog respond accurately', () => {
  const h = loadBackgroundRich({
    tabs: [{ id: 7, url: 'https://perplexity.ai/search', active: true }],
    responders: { 7: Object.assign({}, ACTIVE_CS, { platform: 'perplexity', platformName: 'Perplexity' }) }
  });
  const st = h.deliver(null, { type: 'ats.getStatusForTab', tabId: 7, url: 'https://perplexity.ai/search' });
  assert.equal(st.ok, true);
  assert.equal(st.state, 'active');
  assert.equal(st.badge, 'ON');

  const cat = h.deliver(null, { type: 'ats.getPlatformCatalog' });
  assert.equal(cat.ok, true);
  assert.equal(cat.platforms.length, 7);
});

