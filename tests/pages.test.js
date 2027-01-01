'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { SRC } = require('./helpers/loadExtension');
const { FakeDocument, mountHtmlIntoDocument } = require('./helpers/fakeDom');
const { createSharedStorageHub, defaultSettings } = require('./helpers/pageHarness');

function bootExtensionPage(relHtmlPath, hub, extra) {
  const absHtml = path.resolve(SRC, '..', relHtmlPath);
  const html = fs.readFileSync(absHtml, 'utf8');
  const doc = new FakeDocument();
  mountHtmlIntoDocument(doc, html);

  const createdTabs = [];
  const chrome = hub.makeChrome();
  chrome.tabs = {
    create(info, cb) { createdTabs.push(info.url); if (cb) cb({ id: 77, url: info.url }); }
  };
  chrome.runtime.getURL = (p) => 'chrome-extension://ats-id/' + p;

  const clipboard = [];
  let confirmResponse = true;
  const confirmCalls = [];
  const sandbox = Object.assign({
    console,
    chrome,
    document: doc,
    navigator: { clipboard: { writeText(t) { clipboard.push(String(t)); return Promise.resolve(); } } },
    URL, Date, Math, JSON, Promise, setTimeout, clearTimeout,
    confirm(msg) { confirmCalls.push(msg); return confirmResponse; }
  }, extra || {});
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  const re = /<script\s+src="([^"]+)"><\/script>/g;
  let m;
  const loaded = [];
  while ((m = re.exec(html)) !== null) {
    const scriptAbs = path.resolve(path.dirname(absHtml), m[1]);
    vm.runInContext(fs.readFileSync(scriptAbs, 'utf8'), sandbox, { filename: m[1] });
    loaded.push(scriptAbs);
  }
  const $ = (id) => doc.getElementById(id);
  return {
    doc, chrome, hub, sandbox, createdTabs, clipboard, confirmCalls, $, loaded,
    setConfirm(v) { confirmResponse = !!v; },
    click(id) { $(id).click(); },
    sleep(ms) { return new Promise((r) => setTimeout(r, ms || 0)); }
  };
}

function makeHub(settingsOverrides, events) {
  return createSharedStorageHub({
    'ats.settings': defaultSettings(settingsOverrides),
    'ats.events': events || []
  });
}

test('Settings page: master toggle, mode, theme, storePrompts and debounce persist without clobbering other fields', () => {
  const hub = makeHub({ mode: 'auto', enabled: true, theme: 'dark', storePrompts: false, autoDebounceMs: 600 });
  const s = bootExtensionPage('src/pages/settings.html', hub);

  assert.equal(s.$('enabledToggle').checked, true);
  assert.equal(String(s.$('debounceInput').value), '600');

  // Toggle master OFF from Settings page.
  s.$('enabledToggle').checked = false;
  s.$('enabledToggle').dispatchEvent({ type: 'change' });
  assert.equal(hub.store['ats.settings'].enabled, false);
  assert.equal(hub.store['ats.settings'].mode, 'auto');
  assert.equal(hub.store['ats.settings'].autoDebounceMs, 600);

  // Switch mode to manual and theme to light.
  const modeManual = s.doc.querySelector('input[name="mode"][value="manual"]');
  modeManual.click();
  assert.equal(hub.store['ats.settings'].mode, 'manual');
  assert.equal(hub.store['ats.settings'].enabled, false, 'mode change does NOT re-enable extension');

  const themeLight = s.doc.querySelector('input[name="theme"][value="light"]');
  themeLight.click();
  assert.equal(hub.store['ats.settings'].theme, 'light');
  assert.equal(s.doc.body.classList.contains('light'), true);

  // Invalid debounce rejected; valid debounce accepted.
  s.$('debounceInput').value = '10';
  s.$('debounceInput').dispatchEvent({ type: 'change' });
  assert.equal(hub.store['ats.settings'].autoDebounceMs, 600, 'out-of-range debounce ignored');
  s.$('debounceInput').value = '1500';
  s.$('debounceInput').dispatchEvent({ type: 'change' });
  assert.equal(hub.store['ats.settings'].autoDebounceMs, 1500);

  // Confirm-gated clear history preserves settings; clear all resets data.
  s.hub.store['ats.events'] = [{ id: 'e1', platform: 'claude', originalTokens: 20, optimizedTokens: 10, savedTokens: 10, timestamp: Date.now() }];
  s.setConfirm(false);
  s.click('clear-history-btn');
  assert.equal(s.hub.store['ats.events'].length, 1, 'cancelled confirm does not delete');
  s.setConfirm(true);
  s.click('clear-history-btn');
  assert.equal(s.hub.store['ats.events'].length, 0);
  assert.equal(s.hub.store['ats.settings'].enabled, false, 'clearing history keeps settings');

  s.click('clear-all-btn');
  assert.equal(s.hub.store['ats.settings'], undefined, 'clearAll removes settings key');
  assert.equal(s.hub.store['ats.events'], undefined, 'clearAll removes events key');
  assert.equal(s.$('enabledToggle').checked, true, 'UI re-populated with default settings after reset');

  // Cross-page navigation buttons use extension URLs.
  s.click('open-dashboard-btn');
  s.click('open-compare-btn');
  assert.deepEqual(s.createdTabs, [
    'chrome-extension://ats-id/src/pages/dashboard.html',
    'chrome-extension://ats-id/src/pages/compare.html'
  ]);
});

test('Storage.updateSettings is non-clobbering, ignores prototype keys, and saveSettings merges defaults', async () => {
  const hub = makeHub({ mode: 'manual', theme: 'light', enabled: false });
  const s = bootExtensionPage('src/pages/settings.html', hub);
  const Storage = s.sandbox.AI.Storage;

  await new Promise((resolve) => Storage.updateSettings({ enabled: true }, resolve));
  assert.equal(hub.store['ats.settings'].enabled, true);
  assert.equal(hub.store['ats.settings'].mode, 'manual');
  assert.equal(hub.store['ats.settings'].theme, 'light');

  // Prototype pollution attempt is ignored.
  const evil = JSON.parse('{"__proto__": {"polluted": true}, "mode": "both"}');
  await new Promise((resolve) => Storage.updateSettings(evil, resolve));
  assert.equal({}.polluted, undefined, 'Object.prototype not polluted');
  assert.equal(hub.store['ats.settings'].polluted, undefined);
  assert.equal(hub.store['ats.settings'].mode, 'both');
  assert.equal(hub.store['ats.settings'].theme, 'light');
});

test('Dashboard renders real recorded events only, labels all 7 platforms + manual/compare, and clears with confirmation', () => {
  const now = Date.now();
  const seedEvents = [
    { id: '1', platform: 'chatgpt', mode: 'automatic', timestamp: now - 1000, originalTokens: 100, optimizedTokens: 70, savedTokens: 30, savedPercent: 30 },
    { id: '2', platform: 'claude', mode: 'manual', timestamp: now - 2000, originalTokens: 80, optimizedTokens: 60, savedTokens: 20, savedPercent: 25 },
    { id: '3', platform: 'gemini', mode: 'automatic', timestamp: now - 3000, originalTokens: 50, optimizedTokens: 40, savedTokens: 10, savedPercent: 20 },
    { id: '4', platform: 'aistudio', mode: 'manual', timestamp: now - 4000, originalTokens: 60, optimizedTokens: 45, savedTokens: 15, savedPercent: 25 },
    { id: '5', platform: 'deepseek', mode: 'automatic', timestamp: now - 5000, originalTokens: 70, optimizedTokens: 50, savedTokens: 20, savedPercent: 28.6 },
    { id: '6', platform: 'copilot', mode: 'manual', timestamp: now - 6000, originalTokens: 90, optimizedTokens: 80, savedTokens: 10, savedPercent: 11.1 },
    { id: '7', platform: 'perplexity', mode: 'manual', timestamp: now - 7000, originalTokens: 40, optimizedTokens: 30, savedTokens: 10, savedPercent: 25 },
    { id: '8', platform: 'manual', mode: 'manual', timestamp: now - 8000, originalTokens: 30, optimizedTokens: 20, savedTokens: 10, savedPercent: 33.3 },
    { id: '9', platform: 'compare', mode: 'manual', timestamp: now - 9000, originalTokens: 20, optimizedTokens: 15, savedTokens: 5, savedPercent: 25 }
  ];
  const hub = makeHub({ theme: 'light' }, seedEvents);
  const d = bootExtensionPage('src/pages/dashboard.html', hub);

  const html = d.$('dashboard-content').innerHTML;
  assert.ok(html.includes('Total optimized prompts'));
  assert.ok(html.includes('>9<'), 'shows exact 9 recorded events');
  assert.ok(html.includes('approximate offline estimates') || d.doc.body.textContent.includes('approximate offline estimates'));
  for (const name of ['ChatGPT', 'Claude', 'Google Gemini', 'Google AI Studio', 'DeepSeek', 'Microsoft Copilot', 'Perplexity', 'Manual copy-and-optimize', 'Comparison page']) {
    assert.ok(html.includes(name), 'dashboard includes label: ' + name);
  }
  assert.equal(d.doc.body.classList.contains('light'), true);

  // Navigation to Settings/Comparison.
  d.click('open-settings-btn');
  d.click('open-compare-btn');
  assert.deepEqual(d.createdTabs, [
    'chrome-extension://ats-id/src/pages/settings.html',
    'chrome-extension://ats-id/src/pages/compare.html'
  ]);

  // Clear history requires confirmation.
  d.setConfirm(false);
  d.click('clear-history-btn');
  assert.equal(hub.store['ats.events'].length, 9);
  d.setConfirm(true);
  d.click('clear-history-btn');
  assert.equal(hub.store['ats.events'].length, 0);
  assert.ok(d.$('dashboard-content').innerHTML.includes('No data yet.') || d.$('dashboard-content').innerHTML.includes('No recorded optimizations yet.'));
});

test('Dashboard on empty history shows honest zero/empty state (no demo data)', () => {
  const hub = makeHub({}, []);
  const d = bootExtensionPage('src/pages/dashboard.html', hub);
  const html = d.$('dashboard-content').innerHTML;
  assert.ok(html.includes('No recorded optimizations yet.'));
  assert.ok(html.includes('No data yet.'));
});

test('Comparison page: manual optimize/restore/copy and explicit event recording honoring storePrompts and theme sync', async () => {
  const hub = makeHub({ storePrompts: false, theme: 'dark' });
  const c = bootExtensionPage('src/pages/compare.html', hub);
  const PROMPT = 'Please  just   outline 5 steps to test a Node.js CLI tool.';

  c.$('cmp-input').value = PROMPT;
  c.click('cmp-optimize-btn');
  const optText = c.$('cmp-optimized-out').textContent;
  assert.notEqual(optText, PROMPT);
  assert.ok(c.$('cmp-results').innerHTML.includes('Approximate') || c.$('cmp-results').innerHTML.includes('approximate'));
  assert.equal(hub.store['ats.events'].length, 0, 'running comparison never auto-records');

  // Restore original.
  c.click('cmp-restore-btn');
  assert.equal(c.$('cmp-input').value, PROMPT);
  assert.equal(c.$('cmp-optimized-out').textContent, PROMPT);

  // Re-run and record explicit event with storePrompts=false.
  c.click('cmp-optimize-btn');
  c.click('cmp-record-btn');
  assert.equal(hub.store['ats.events'].length, 1);
  assert.equal(hub.store['ats.events'][0].platform, 'compare');
  assert.equal(hub.store['ats.events'][0].originalText, undefined);

  // Copy optimized to clipboard.
  c.click('cmp-copy-btn');
  await c.sleep(10);
  assert.ok(c.clipboard.length >= 1, 'copied optimized text to clipboard');

  // storePrompts=true stores prompt text when user explicitly opts in.
  await new Promise((resolve) => c.sandbox.AI.Storage.updateSettings({ storePrompts: true }, resolve));
  c.$('cmp-input').value = PROMPT + ' Please.';
  c.click('cmp-optimize-btn');
  c.click('cmp-record-btn');
  assert.equal(hub.store['ats.events'].length, 2);
  assert.equal(hub.store['ats.events'][1].originalText, PROMPT + ' Please.');

  // Theme change in another context updates comparison page without error.
  await new Promise((resolve) => c.sandbox.AI.Storage.updateSettings({ theme: 'light' }, resolve));
  assert.equal(c.doc.body.classList.contains('light'), true);
});
