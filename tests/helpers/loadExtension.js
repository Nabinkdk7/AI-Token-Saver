'use strict';
/**
 * Test harness: loads the extension's classic scripts into a Node vm
 * context, with a Chrome-shaped mock chrome.storage.local (including
 * storage.onChanged with { key: { oldValue, newValue } } and areaName),
 * plus lightweight chrome.action / chrome.tabs / chrome.runtime helpers
 * for background and popup tests.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', '..', 'src');

function makeEvent() {
  const listeners = [];
  return {
    listeners,
    addListener(fn) { listeners.push(fn); },
    removeListener(fn) {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    hasListener(fn) { return listeners.indexOf(fn) !== -1; },
    clear() { listeners.length = 0; },
    fire(...args) {
      listeners.slice().forEach((fn) => fn(...args));
    }
  };
}

function createChromeMock(initial) {
  const store = Object.assign({}, initial || {});
  const storageChanged = makeEvent();

  function emitStorageChange(changes) {
    storageChanged.fire(changes, 'local');
  }

  const actionCalls = { setIcon: [], setBadgeText: [], setBadgeBackgroundColor: [], setTitle: [] };
  const actionByTab = {};

  function recordAction(kind, details, cb) {
    actionCalls[kind].push(details);
    const key = details && details.tabId !== undefined && details.tabId !== null ? details.tabId : 'default';
    actionByTab[key] = actionByTab[key] || {};
    if (kind === 'setIcon') actionByTab[key].icon = details.path;
    if (kind === 'setBadgeText') actionByTab[key].badge = details.text;
    if (kind === 'setBadgeBackgroundColor') actionByTab[key].badgeColor = details.color;
    if (kind === 'setTitle') actionByTab[key].title = details.title;
    if (typeof cb === 'function') cb();
    return undefined;
  }

  const runtimeMessages = [];
  const runtimeSenders = [];

  const chrome = {
    storage: {
      local: {
        get(keys, cb) {
          let res = {};
          if (Array.isArray(keys)) {
            keys.forEach((k) => {
              if (Object.prototype.hasOwnProperty.call(store, k)) res[k] = store[k];
            });
          } else if (typeof keys === 'string') {
            if (Object.prototype.hasOwnProperty.call(store, keys)) res[keys] = store[keys];
          } else if (keys && typeof keys === 'object') {
            Object.keys(keys).forEach((k) => {
              res[k] = Object.prototype.hasOwnProperty.call(store, k) ? store[k] : keys[k];
            });
          } else {
            res = Object.assign({}, store);
          }
          cb(res);
        },
        set(items, cb) {
          const changes = {};
          Object.keys(items || {}).forEach((k) => {
            changes[k] = { oldValue: store[k], newValue: items[k] };
            store[k] = items[k];
          });
          if (cb) cb();
          if (Object.keys(changes).length) emitStorageChange(changes);
        },
        remove(keys, cb) {
          const arr = Array.isArray(keys) ? keys : [keys];
          const changes = {};
          arr.forEach((k) => {
            if (Object.prototype.hasOwnProperty.call(store, k)) {
              changes[k] = { oldValue: store[k], newValue: undefined };
              delete store[k];
            }
          });
          if (cb) cb();
          if (Object.keys(changes).length) emitStorageChange(changes);
        },
        clear(cb) {
          const changes = {};
          Object.keys(store).forEach((k) => {
            changes[k] = { oldValue: store[k], newValue: undefined };
            delete store[k];
          });
          if (cb) cb();
          if (Object.keys(changes).length) emitStorageChange(changes);
        }
      },
      onChanged: {
        addListener: storageChanged.addListener,
        removeListener: storageChanged.removeListener
      }
    },
    action: {
      calls: actionCalls,
      byTab: actionByTab,
      setIcon(details, cb) { return recordAction('setIcon', details, cb); },
      setBadgeText(details, cb) { return recordAction('setBadgeText', details, cb); },
      setBadgeBackgroundColor(details, cb) { return recordAction('setBadgeBackgroundColor', details, cb); },
      setTitle(details, cb) { return recordAction('setTitle', details, cb); },
      getTab(tabId) {
        return actionByTab[tabId] || actionByTab.default || {};
      }
    },
    tabs: {
      onUpdated: makeEvent(),
      onActivated: makeEvent(),
      onRemoved: makeEvent(),
      onReplaced: makeEvent(),
      query(q, cb) { cb(chrome.tabs._queryResult || []); },
      get(tabId, cb) { const t = (chrome.tabs._tabList || []).find((x) => x && x.id === tabId); cb(t || null); },
      create(opts, cb) { if (cb) cb(Object.assign({ id: 1 }, opts)); },
      sendMessage(tabId, msg, cb) {
        if (chrome.tabs._sendMessageImpl) return chrome.tabs._sendMessageImpl(tabId, msg, cb);
        if (typeof cb === 'function') cb(undefined);
      },
      _queryResult: [],
      _tabList: [],
      _sendMessageImpl: null
    },
    runtime: {
      lastError: null,
      onInstalled: makeEvent(),
      onStartup: makeEvent(),
      onMessage: makeEvent(),
      getURL(p) { return 'chrome-extension://test-extension/' + p; },
      sendMessage(msg, cb) {
        runtimeMessages.push(msg);
        const ret = chrome.runtime._sendMessageImpl ? chrome.runtime._sendMessageImpl(msg, runtimeSenders) : { ok: true };
        if (typeof cb === 'function') cb(ret);
        return undefined;
      },
      _sendMessageImpl: null
    }
  };

  chrome.storage.onChanged._event = storageChanged;
  chrome._store = store;
  chrome._runtimeMessages = runtimeMessages;
  return chrome;
}

const DEFAULT_FILES = [
  'core/localTokenizer.js',
  'core/tokenEstimator.js',
  'core/contentClassifier.js',
  'core/validationEngine.js',
  'core/promptAnalyzer.js',
  'core/promptOptimizer.js',
  'core/behaviorTester.js',
  'core/storageManager.js',
  'core/statisticsManager.js',
  'adapters/platformRegistry.js',
  'adapters/websiteAdapters.js',
  'adapters/chatgptAdapter.js',
  'adapters/claudeAdapter.js',
  'adapters/geminiAdapter.js',
  'adapters/aiStudioAdapter.js',
  'adapters/deepseekAdapter.js',
  'adapters/copilotAdapter.js',
  'adapters/perplexityAdapter.js'
];

function loadExtension(files, chromeMock, extraSandbox) {
  const sandbox = Object.assign({
    console,
    chrome: chromeMock || createChromeMock(),
    URL,
    Date,
    Math,
    JSON,
    setTimeout,
    clearTimeout,
    Promise
  }, extraSandbox || {});
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const list = files || DEFAULT_FILES;
  list.forEach((rel) => {
    const code = fs.readFileSync(path.join(SRC, rel), 'utf8');
    vm.runInContext(code, sandbox, { filename: rel });
  });
  return sandbox;
}

function contentScriptFiles() {
  const manifest = JSON.parse(fs.readFileSync(path.join(SRC, '..', 'manifest.json'), 'utf8'));
  const js = [];
  for (const cs of manifest.content_scripts || []) {
    for (const rel of cs.js || []) {
      const relToSrc = rel.replace(/^src\//, '');
      if (js.indexOf(relToSrc) === -1) js.push(relToSrc);
    }
  }
  return js;
}

module.exports = { loadExtension, createChromeMock, makeEvent, contentScriptFiles, SRC, DEFAULT_FILES };
