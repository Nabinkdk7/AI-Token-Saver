'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { SRC } = require('./helpers/loadExtension');
const { FakeDocument, mountHtmlIntoDocument } = require('./helpers/fakeDom');
const { PLATFORM_SCENARIOS, createSharedStorageHub, bootContentPage } = require('./helpers/pageHarness');

const POPUP_DIR = path.join(SRC, 'popup');

function scriptSrcsFromHtml(htmlFilePath) {
  const html = fs.readFileSync(htmlFilePath, 'utf8');
  const base = path.dirname(htmlFilePath);
  const out = [];
  const re = /<script\s+src="([^"]+)"><\/script>/g;
  let m;
  while ((m = re.exec(html)) !== null) out.push(path.resolve(base, m[1]));
  return out;
}

// Evaluate a serialized function in a clean context containing ONLY the given
// document (simulates Chrome's chrome.scripting.executeScript({ func })).
function runSerializedFuncInDoc(func, targetDoc) {
  const src = '(' + func.toString() + ')()';
  return vm.runInNewContext(src, { document: targetDoc, window: {} }, { timeout: 2000 });
}

function bootPopup(opts) {
  opts = opts || {};
  const hub = opts.hub || createSharedStorageHub({ 'ats.settings': Object.assign({
    mode: 'auto', autoDebounceMs: 30, autoSuggest: true, showComparison: true,
    storePrompts: false, theme: 'dark', enabled: true
  }, opts.settings || {}), 'ats.events': [] });

  const activeTab = { id: opts.tabId || 1, url: opts.tabUrl || 'https://chatgpt.com/', active: true };
  const contentPage = opts.contentPage || null;
  const scanDoc = opts.scanDoc || (contentPage ? contentPage.doc : new FakeDocument());
  const unreachable = !!opts.unreachable;

  const createdTabs = [];
  const tabMessages = [];
  const scriptCalls = [];
  const clipboard = [];
  const chrome = hub.makeChrome();

  chrome.tabs = {
    query(q, cb) { cb([activeTab]); },
    create(info, cb) { createdTabs.push(info.url); if (cb) cb(Object.assign({ id: 500 + createdTabs.length }, info)); },
    sendMessage(tabId, msg, cb) {
      tabMessages.push({ tabId, type: msg && msg.type });
      if (unreachable || !contentPage) {
        chrome.runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
        cb(undefined);
        chrome.runtime.lastError = null;
        return;
      }
      const resp = contentPage.sendMessage(msg, { tab: { id: tabId }, url: activeTab.url });
      if (!resp) {
        chrome.runtime.lastError = { message: 'No response' };
        cb(undefined);
        chrome.runtime.lastError = null;
      } else {
        cb(resp);
      }
    }
  };
  chrome.scripting = {
    executeScript(details, cb) {
      scriptCalls.push({ target: details.target, funcName: details.func.name });
      // Like real Chrome extension IPC, deliver asynchronously and outside any
      // outer API callback's runtime.lastError scope.
      setTimeout(() => {
        if (opts.denyScripting) {
          chrome.runtime.lastError = { message: 'Cannot access contents of the page' };
          cb(undefined);
          chrome.runtime.lastError = null;
          return;
        }
        const result = runSerializedFuncInDoc(details.func, scanDoc);
        cb([{ result }]);
      }, 0);
    }
  };
  chrome.runtime.getURL = (p) => 'chrome-extension://ats-test-id/' + p;

  const doc = new FakeDocument();
  mountHtmlIntoDocument(doc, fs.readFileSync(path.join(POPUP_DIR, 'popup.html'), 'utf8'));

  const sandbox = {
    console: {
      log() {}, info() {}, warn() {}, error() {},
      _spy(...args) { sandbox.__consoleCalls.push(args); }
    },
    chrome,
    document: doc,
    navigator: {
      clipboard: {
        writeText(text) {
          clipboard.push(String(text));
          return Promise.resolve();
        }
      }
    },
    URL,
    Date,
    Math,
    JSON,
    Promise,
    setTimeout,
    clearTimeout
  };
  sandbox.__consoleCalls = [];
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  const scripts = scriptSrcsFromHtml(path.join(POPUP_DIR, 'popup.html'));
  assert.ok(scripts.length >= 5, 'popup.html loads core scripts and popup.js');
  for (const abs of scripts) {
    vm.runInContext(fs.readFileSync(abs, 'utf8'), sandbox, { filename: path.relative(SRC, abs) });
  }

  const $ = (id) => doc.getElementById(id);
  return {
    chrome, doc, hub, sandbox, contentPage, createdTabs, tabMessages, scriptCalls, clipboard, $,
    click(id) { $(id).click(); },
    async sleep(ms) { return new Promise((r) => setTimeout(r, ms || 0)); }
  };
}

const PROMPT = 'Please  just   summarize the quarterly unicorn-revenue numbers for 37 accounts.';

test('popup shows real dedicated-adapter status, estimates, mode/theme/storePrompts controls and master toggle', async () => {
  const hub = createSharedStorageHub({
    'ats.settings': { mode: 'auto', autoDebounceMs: 30, autoSuggest: true, showComparison: true, storePrompts: false, theme: 'dark', enabled: true },
    'ats.events': []
  });
  const sc = PLATFORM_SCENARIOS[0];
  const page = bootContentPage({ hub, scenario: sc, promptText: PROMPT });
  const pop = bootPopup({ hub, contentPage: page, tabUrl: sc.url });

  assert.equal(pop.$('masterToggle').checked, true);
  assert.equal(pop.$('master-label').textContent, 'Extension ON');
  assert.equal(pop.$('platform-display').textContent, 'ChatGPT');
  assert.equal(pop.$('integration-pill').textContent, 'Full adapter');
  assert.ok(pop.$('integration-status').textContent.includes('Dedicated adapter'));
  assert.ok(pop.$('auto-status').textContent.includes('Active'));
  assert.equal(pop.$('editor-status').textContent.includes('Textarea'), true);
  assert.notEqual(pop.$('origTokenEstimate').textContent, '--', 'token estimate rendered');
  assert.notEqual(pop.$('estSavings').textContent, '--');
  assert.equal(pop.$('manual-optimize-btn').disabled, false);

  // Mode switch (partial update preserves other settings).
  pop.click('mode-both');
  assert.equal(hub.store['ats.settings'].mode, 'both');
  assert.equal(hub.store['ats.settings'].enabled, true);
  assert.ok(pop.$('mode-both').classList.contains('ats-mode-active'));
  assert.equal(page.sendMessage({ type: 'ats.getStatus' }).mode, 'both', 'content script learns new mode via storage');

  // Theme toggle -> light theme class and persisted setting.
  pop.click('theme-btn');
  assert.equal(hub.store['ats.settings'].theme, 'light');
  assert.equal(pop.doc.body.classList.contains('light'), true);

  // storePrompts toggle.
  pop.$('storePromptsToggle').checked = true;
  pop.$('storePromptsToggle').dispatchEvent({ type: 'change' });
  assert.equal(hub.store['ats.settings'].storePrompts, true);

  // Master switch OFF via popup -> persisted, non-clobbering, content script deactivated, page optimize disabled.
  pop.$('masterToggle').checked = false;
  pop.$('masterToggle').dispatchEvent({ type: 'change' });
  assert.equal(hub.store['ats.settings'].enabled, false);
  assert.equal(hub.store['ats.settings'].mode, 'both', 'mode NOT reset by master toggle');
  assert.equal(hub.store['ats.settings'].theme, 'light', 'theme NOT reset by master toggle');
  assert.equal(hub.store['ats.settings'].storePrompts, true, 'storePrompts NOT reset by master toggle');
  assert.equal(pop.$('masterToggle').checked, false);
  assert.equal(pop.$('master-label').textContent, 'Extension OFF');
  assert.equal(pop.$('integration-pill').textContent, 'OFF');
  assert.equal(pop.$('manual-optimize-btn').disabled, true, 'page-connected optimize disabled while OFF');
  assert.equal(pop.$('manual-run-btn').disabled, false, 'local manual optimize still available while OFF');
  assert.equal(pop.$('scan-page-btn').disabled, false, 'explicit read-only scan still available while OFF');
  assert.equal(page.sendMessage({ type: 'ats.getStatus' }).state, 'disabled', 'content script turned OFF by popup master switch');

  // Master switch back ON via popup -> content script reactivates.
  pop.$('masterToggle').checked = true;
  pop.$('masterToggle').dispatchEvent({ type: 'change' });
  assert.equal(hub.store['ats.settings'].enabled, true);
  assert.equal(pop.$('master-label').textContent, 'Extension ON');
  assert.equal(pop.$('manual-optimize-btn').disabled, false);
  assert.equal(page.sendMessage({ type: 'ats.getStatus' }).state, 'active');

  // No prompt text ever logged or placed in URLs.
  assert.ok(!JSON.stringify(pop.createdTabs).includes('unicorn-revenue'));
  assert.ok(!JSON.stringify(hub.sentMessages).includes('unicorn-revenue'), 'background status messages never carry prompt text');
});

test('popup Optimize current prompt opens page comparison, and approve records one event', () => {
  const sc = PLATFORM_SCENARIOS[3]; // AI Studio
  const hub = createSharedStorageHub({
    'ats.settings': { mode: 'manual', autoDebounceMs: 30, autoSuggest: true, showComparison: true, storePrompts: false, theme: 'dark', enabled: true },
    'ats.events': []
  });
  const page = bootContentPage({ hub, scenario: sc, url: sc.url, kind: 'contenteditable', promptText: PROMPT });
  const pop = bootPopup({ hub, contentPage: page, tabUrl: sc.url });

  pop.click('manual-optimize-btn');
  assert.ok(page.doc.getElementById('ats-compare-overlay'), 'comparison overlay opened on page by popup button');
  assert.ok(pop.$('prompt-status').textContent.includes('Comparison opened'));
  assert.notEqual(pop.$('origTokenEstimate').textContent, '--');
  assert.equal(page.events.length, 0);

  page.clickAct(page.doc.getElementById('ats-compare-overlay'), 'approve');
  assert.equal(page.events.length, 1);
  assert.equal(page.events[0].platform, sc.id);
  assert.equal(page.events[0].mode, 'manual');
});

test('popup local manual optimize -> copy fallback on unsupported site: honest status, once-per-result event, storePrompts', async () => {
  const pop = bootPopup({
    tabUrl: 'https://example.com/articles/123',
    unreachable: true // content script not injected here
  });

  assert.equal(pop.$('platform-display').textContent, 'Unsupported website');
  assert.equal(pop.$('integration-pill').textContent, 'Manual only');
  assert.ok(pop.$('integration-status').textContent.includes('manual copy-and-optimize'));
  assert.equal(pop.tabMessages.length, 0, 'popup does not message non-injected tabs for status');

  pop.$('manual-input').value = PROMPT;
  pop.click('manual-run-btn');
  const optOut = pop.$('manual-output').value;
  assert.ok(optOut && optOut !== PROMPT, 'local optimizer produced shorter text');
  assert.ok(pop.$('manual-est').textContent.includes('Approximate offline estimate'));
  assert.equal(pop.hub.store['ats.events'].length, 0, 'no event recorded before Copy result');

  pop.click('manual-copy-btn');
  await pop.sleep(10);
  assert.equal(pop.clipboard[0], optOut, 'optimized result copied to clipboard');
  const evs = pop.hub.store['ats.events'];
  assert.equal(evs.length, 1, 'Copy result of a changed manual result records exactly one event');
  assert.equal(evs[0].originalText, undefined, 'storePrompts=false stores no prompt text');
  assert.equal(evs[0].manualFallback, true);

  // Second copy of the same result is deduplicated.
  pop.click('manual-copy-btn');
  await pop.sleep(10);
  assert.equal(pop.hub.store['ats.events'].length, 1, 'duplicate copy of same result records no extra event');

  // Opt into storePrompts and produce a fresh result.
  pop.$('storePromptsToggle').checked = true;
  pop.$('storePromptsToggle').dispatchEvent({ type: 'change' });
  pop.$('manual-input').value = PROMPT + ' Again.';
  pop.click('manual-run-btn');
  pop.click('manual-copy-btn');
  await pop.sleep(10);
  const evs2 = pop.hub.store['ats.events'];
  assert.equal(evs2.length, 2);
  assert.equal(evs2[1].originalText, PROMPT + ' Again.', 'storePrompts=true stores prompt text on explicit opt-in');

  // Unchanged prompt optimization -> copy records nothing new.
  const already = 'Summarize `a = 1` at https://example.com for 3 users.';
  pop.$('manual-input').value = already;
  pop.click('manual-run-btn');
  pop.click('manual-copy-btn');
  await pop.sleep(10);
  assert.equal(pop.hub.store['ats.events'].length, 2, 'unchanged text never records savings event');

  // Navigation buttons open the three pages via extension URLs.
  pop.click('open-dashboard');
  pop.click('open-compare');
  pop.click('open-settings');
  assert.deepEqual(pop.createdTabs, [
    'chrome-extension://ats-test-id/src/pages/dashboard.html',
    'chrome-extension://ats-test-id/src/pages/compare.html',
    'chrome-extension://ats-test-id/src/pages/settings.html'
  ]);
});

test('popup local manual tools remain usable while master switch is OFF', async () => {
  const pop = bootPopup({ settings: { enabled: false }, tabUrl: 'https://chatgpt.com/' });
  assert.equal(pop.$('master-label').textContent, 'Extension OFF');
  assert.equal(pop.$('manual-optimize-btn').disabled, true);

  pop.$('manual-input').value = PROMPT;
  pop.click('manual-run-btn');
  assert.ok(pop.$('manual-output').value, 'local manual run works while master OFF');
  assert.ok(!pop.$('manual-est').textContent.startsWith('Extension is OFF'));
  pop.click('manual-copy-btn');
  await pop.sleep(10);
  assert.equal(pop.clipboard.length, 1, 'copy works while master OFF');
});

test('popup on unreachable content script on supported host: shows Not connected + reload guidance, explicit fallback works', async () => {
  const targetDoc = new FakeDocument();
  const ta = targetDoc.createElement('textarea');
  ta.setAttribute('placeholder', 'Message Claude');
  ta.value = PROMPT;
  targetDoc.body.appendChild(ta);

  const pop = bootPopup({
    tabUrl: 'https://claude.ai/chat/abc',
    unreachable: true,
    scanDoc: targetDoc
  });
  assert.equal(pop.$('integration-pill').textContent, 'Not connected');
  assert.equal(pop.$('integration-status').textContent, 'Content script not responding on this tab');
  assert.ok(pop.$('status-note').textContent.includes('Reload this AI tab'), 'explicitly tells user to reload AI tab');

  // Clicking manual-optimize on unreachable tab falls back to read-only generic scan + local optimize.
  pop.click('manual-optimize-btn');
  assert.equal(pop.scriptCalls.length, 1, 'read-only scripting scan executed once on explicit click');
  await pop.sleep(15);
  assert.equal(pop.scriptCalls[0].target.tabId, 1);
  assert.equal(pop.$('manual-input').value, PROMPT, 'page prompt copied read-only into manual box');
  assert.ok(pop.$('manual-output').value.length > 0, 'optimized locally');
  assert.ok(pop.$('prompt-status').textContent.toLowerCase().includes('generically'), 'honestly labeled as generic fallback');
  assert.equal(ta.value, PROMPT, 'page textarea was NOT modified by read-only scan or popup optimize');
});

test('popup on non-injected DeepSeek family URL labels platform with manual-only URL note', () => {
  const pop = bootPopup({ tabUrl: 'https://www.deepseek.com/', unreachable: true });
  assert.equal(pop.$('platform-display').textContent, 'DeepSeek (this URL: manual only)');
  assert.equal(pop.$('integration-pill').textContent, 'Manual only');
  assert.ok(pop.$('integration-status').textContent.includes('Not auto-injected on this URL'));
});

test('scanPagePrompt and WA.pageScanFunction are self-contained, read-only, and skip unsafe/non-prompt elements', () => {
  // Obtain scanPagePrompt from a booted popup context and WA.pageScanFunction via loadExtension.
  const pop = bootPopup({ tabUrl: 'https://example.com/' });
  const { loadExtension } = require('./helpers/loadExtension');
  const AI = loadExtension().AI;
  const scanners = [pop.sandbox.__ATS_POPUP_TEST__.scanPagePrompt, AI.WebsiteAdapters.pageScanFunction];

  for (const fn of scanners) {
    // Plain div (NO contenteditable attribute!) must NOT be treated as contenteditable.
    const doc = new FakeDocument();
    const plainDiv = doc.createElement('div');
    plainDiv.setAttribute('placeholder', 'Message Prompt');
    plainDiv.className = 'prompt editor composer';
    plainDiv.textContent = 'NOT AN EDITOR';
    doc.body.appendChild(plainDiv);

    const input = doc.createElement('input');
    input.setAttribute('type', 'text');
    input.setAttribute('placeholder', 'Ask anything');
    input.value = 'INPUT FIELD';
    doc.body.appendChild(input);

    const search = doc.createElement('textarea');
    search.setAttribute('placeholder', 'Search chats');
    search.value = 'SEARCH QUERY';
    doc.body.appendChild(search);

    const pw = doc.createElement('input');
    pw.setAttribute('type', 'password');
    pw.value = 'hunter2';
    doc.body.appendChild(pw);

    const ro = doc.createElement('textarea');
    ro.setAttribute('readonly', '');
    ro.setAttribute('placeholder', 'Ask anything');
    ro.value = 'READONLY TEXT';
    doc.body.appendChild(ro);

    // Only the readonly/plain/input/search fields exist -> must refuse.
    let r = runSerializedFuncInDoc(fn, doc);
    assert.equal(r.found, false, 'refuses page with only unsafe or non-editable candidates: ' + JSON.stringify(r));
    assert.equal(r.text, '');
    assert.equal(plainDiv.textContent, 'NOT AN EDITOR');

    // Add one genuine prompt textarea -> finds it, leaves DOM and all other fields untouched.
    const real = doc.createElement('textarea');
    real.setAttribute('placeholder', 'Ask anything');
    real.value = PROMPT;
    doc.body.appendChild(real);
    let inputEvents = 0;
    real.addEventListener('input', () => { inputEvents++; });
    r = runSerializedFuncInDoc(fn, doc);
    assert.equal(r.found, true, 'finds genuine prompt box');
    assert.equal(r.text, PROMPT);
    assert.ok(r.reason.toLowerCase().includes('not a dedicated') || r.reason.toLowerCase().includes('not a verified'), 'explicitly disclaims full integration');
    assert.equal(inputEvents, 0, 'read-only scan dispatches zero input events');
    assert.equal(real.value, PROMPT, 'page input unchanged');
    assert.equal(input.value, 'INPUT FIELD');
    assert.equal(search.value, 'SEARCH QUERY');
    assert.equal(ro.value, 'READONLY TEXT');

    // Also verify plain <div contenteditable="true"> works when textContent is set.
    const ceDoc = new FakeDocument();
    const ce = ceDoc.createElement('div');
    ce.setAttribute('contenteditable', 'true');
    ce.setAttribute('role', 'textbox');
    ce.setAttribute('aria-label', 'Enter a prompt');
    ce.textContent = PROMPT;
    ceDoc.body.appendChild(ce);
    const rce = runSerializedFuncInDoc(fn, ceDoc);
    assert.equal(rce.found, true, 'finds contenteditable prompt box');
    assert.equal(rce.text, PROMPT);
  }
});
