'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createChromeMock } = require('./helpers/loadExtension');

const BG_PATH = path.join(__dirname, '..', 'src', 'background', 'background.js');

function loadBackground(initialStore) {
  const chrome = createChromeMock(initialStore);
  const installed = [];
  const messages = [];
  chrome.runtime = {
    onInstalled: { addListener(fn) { installed.push(fn); } },
    onMessage: { addListener(fn) { messages.push(fn); } },
    getURL(p) { return 'chrome-extension://test-ext/' + p; }
  };
  chrome.tabs = {
    created: [],
    create(opts) { this.created.push(opts); },
    query(q, cb) { cb([{ id: 11, url: 'https://chat.deepseek.com/' }]); }
  };
  const ctx = vm.createContext({ chrome, console });
  vm.runInContext(fs.readFileSync(BG_PATH, 'utf8'), ctx, { filename: 'background.js' });
  return { chrome, installed, messages };
}

test('background service worker seeds default settings on install without overwriting user settings', () => {
  const { chrome, installed } = loadBackground({ 'ats.settings': { mode: 'both', theme: 'light' } });
  assert.equal(installed.length, 1);
  installed[0]();
  const s = chrome._store['ats.settings'];
  assert.equal(s.mode, 'both');
  assert.equal(s.theme, 'light');
  assert.equal(s.storePrompts, false);
  assert.deepEqual(Array.from(chrome._store['ats.events']), []);
});

test('background onInstalled does not wipe recorded events on extension update', () => {
  const existing = [{ id: 'e1', timestamp: 123 }];
  const { chrome, installed } = loadBackground({ 'ats.events': existing });
  installed[0]();
  assert.equal(chrome._store['ats.events'].length, 1);
  assert.equal(chrome._store['ats.events'][0].id, 'e1');
});

test('background handles openPage and activeTabInfo messages locally', () => {
  const { chrome, messages } = loadBackground();
  let openResp = null;
  messages[0]({ type: 'ats.openPage', page: 'compare.html' }, {}, (r) => { openResp = r; });
  assert.equal(openResp.ok, true);
  assert.equal(chrome.tabs.created[0].url, 'chrome-extension://test-ext/src/pages/compare.html');

  let tabInfo = null;
  messages[0]({ type: 'ats.getActiveTabInfo' }, {}, (r) => { tabInfo = r; });
  assert.equal(tabInfo.ok, true);
  assert.equal(tabInfo.platform, 'deepseek');
  assert.equal(tabInfo.tabId, 11);
});
