'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { SRC } = require('./helpers/loadExtension');
const { FakeDocument, mountHtmlIntoDocument } = require('./helpers/fakeDom');
const {
  PLATFORM_SCENARIOS,
  createSharedStorageHub,
  defaultSettings,
  bootContentPage,
  setText,
  getText
} = require('./helpers/pageHarness');

function makeHub(settingsOverrides, events) {
  return createSharedStorageHub({
    'ats.settings': defaultSettings(settingsOverrides),
    'ats.events': events || []
  });
}

// Same mounting pattern as pages.test.js: runs the page's real <script src>
// tags in HTML order against a fake DOM and shared chrome.storage hub.
function bootExtensionPage(relHtmlPath, hub) {
  const absHtml = path.resolve(SRC, '..', relHtmlPath);
  const html = fs.readFileSync(absHtml, 'utf8');
  const doc = new FakeDocument();
  mountHtmlIntoDocument(doc, html);

  const chrome = hub.makeChrome();
  chrome.tabs = { create(info, cb) { if (cb) cb({ id: 77, url: info.url }); } };
  chrome.runtime.getURL = (p) => 'chrome-extension://ats-id/' + p;

  const clipboard = [];
  const sandbox = {
    console,
    chrome,
    document: doc,
    navigator: { clipboard: { writeText(t) { clipboard.push(String(t)); return Promise.resolve(); } } },
    URL, Date, Math, JSON, Promise, setTimeout, clearTimeout,
    confirm() { return true; }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  const re = /<script\s+src="([^"]+)"><\/script>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const scriptAbs = path.resolve(path.dirname(absHtml), m[1]);
    vm.runInContext(fs.readFileSync(scriptAbs, 'utf8'), sandbox, { filename: m[1] });
  }
  const $ = (id) => doc.getElementById(id);
  return {
    doc, chrome, hub, sandbox, clipboard, $,
    click(id) { $(id).click(); },
    sleep(ms) { return new Promise((r) => setTimeout(r, ms || 0)); }
  };
}

function scriptSrcsFromHtml(htmlFilePath) {
  const html = fs.readFileSync(htmlFilePath, 'utf8');
  const base = path.dirname(htmlFilePath);
  const out = [];
  const re = /<script\s+src="([^"]+)"><\/script>/g;
  let m;
  while ((m = re.exec(html)) !== null) out.push(path.resolve(base, m[1]));
  return out;
}

// Same popup harness pattern as popup.test.js.
function bootPopup(opts) {
  opts = opts || {};
  const hub = opts.hub || createSharedStorageHub({
    'ats.settings': defaultSettings({ compressLogs: false, storePrompts: false }),
    'ats.events': []
  });
  const activeTab = { id: 1, url: opts.tabUrl || 'https://chatgpt.com/', active: true };
  const contentPage = null;
  const clipboard = [];
  const chrome = hub.makeChrome();

  chrome.tabs = {
    query(q, cb) { cb([activeTab]); },
    create(info, cb) { if (cb) cb(Object.assign({ id: 500 }, info)); },
    sendMessage(tabId, msg, cb) {
      chrome.runtime.lastError = { message: 'Could not establish connection.' };
      cb(undefined);
      chrome.runtime.lastError = null;
    }
  };
  chrome.scripting = {
    executeScript(details, cb) {
      setTimeout(() => {
        chrome.runtime.lastError = { message: 'Cannot access contents of the page' };
        cb(undefined);
        chrome.runtime.lastError = null;
      }, 0);
    }
  };
  chrome.runtime.getURL = (p) => 'chrome-extension://ats-test-id/' + p;

  const doc = new FakeDocument();
  const popupHtmlPath = path.join(SRC, 'popup', 'popup.html');
  mountHtmlIntoDocument(doc, fs.readFileSync(popupHtmlPath, 'utf8'));

  const sandbox = {
    console: { log() {}, info() {}, warn() {}, error() {} },
    chrome,
    document: doc,
    navigator: {
      clipboard: {
        writeText(text) { clipboard.push(String(text)); return Promise.resolve(); }
      }
    },
    URL, Date, Math, JSON, Promise, setTimeout, clearTimeout,
    confirm() { return true; }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  const scripts = scriptSrcsFromHtml(popupHtmlPath);
  for (const abs of scripts) {
    vm.runInContext(fs.readFileSync(abs, 'utf8'), sandbox, { filename: path.relative(SRC, abs) });
  }
  const $ = (id) => doc.getElementById(id);
  return {
    chrome, doc, hub, sandbox, clipboard, $,
    click(id) { $(id).click(); },
    sleep(ms) { return new Promise((r) => setTimeout(r, ms || 0)); }
  };
}

const PROMPT = 'Please  just   write a function to parse CSV rows into JSON objects for 42 records.';

test('compare.html: explanation panel, Accept/Reject/Restore/Copy semantics and explicit-only event recording', async () => {
  const hub = makeHub({ compressLogs: false, storePrompts: false });
  const c = bootExtensionPage('src/pages/compare.html', hub);
  const events = () => hub.store['ats.events'] || [];

  c.$('cmp-platform').value = 'claude';
  c.$('cmp-input').value = PROMPT;
  c.click('cmp-optimize-btn');

  const explHtml = c.$('cmp-explanation').innerHTML;
  assert.ok(explHtml.includes('ats-explain'), 'explanation panel rendered');
  assert.ok(explHtml.includes('ats-explain-status'), 'safety validation status shown');
  assert.ok(explHtml.includes('What changed / removed'));
  assert.ok(explHtml.includes('What was preserved'));
  assert.ok(explHtml.includes('Why (transparent rules)'));
  assert.ok(explHtml.includes('Offline estimate'));
  assert.ok(explHtml.includes('cannot prove identical model responses'), 'explanation disclaimer shown');
  assert.ok(c.$('cmp-results').innerHTML.includes('Approximate offline estimates'));
  assert.ok(c.$('cmp-results').innerHTML.includes('claude profile'));
  assert.equal(c.$('cmp-original-out').textContent, PROMPT);
  assert.notEqual(c.$('cmp-optimized-out').textContent, PROMPT);
  assert.equal(events().length, 0, 'Optimize never records an event');

  // Copy optimized and Copy original do not record and do not touch input box.
  const optText = c.$('cmp-optimized-out').textContent;
  c.click('cmp-copy-btn');
  await c.sleep(5);
  assert.deepEqual(c.clipboard, [optText]);
  c.click('cmp-copy-original-btn');
  await c.sleep(5);
  assert.deepEqual(c.clipboard, [optText, PROMPT]);
  assert.equal(c.$('cmp-input').value, PROMPT, 'copy actions never alter input box');
  assert.equal(events().length, 0, 'copy actions record nothing');
});

test('compare.html: Accept, Copy original after Accept, Reject after Accept, Restore and Record rules', async () => {
  const hub = makeHub({ compressLogs: false, storePrompts: false });
  const c = bootExtensionPage('src/pages/compare.html', hub);
  const events = () => hub.store['ats.events'] || [];

  c.$('cmp-input').value = PROMPT;
  c.click('cmp-optimize-btn');
  const optimized = c.$('cmp-optimized-out').textContent;

  // Accept puts optimized text into input box without recording.
  c.click('cmp-accept-btn');
  assert.equal(c.$('cmp-input').value, optimized);
  assert.equal(events().length, 0);

  // Copy original still copies the ORIGINAL text even after Accept replaced input box.
  c.click('cmp-copy-original-btn');
  await c.sleep(5);
  assert.equal(c.clipboard[c.clipboard.length - 1], PROMPT, 'Copy original uses lastOriginal, not edited input');
  assert.equal(events().length, 0);

  // Reject after Accept restores original into input box and blocks stale event recording.
  c.click('cmp-reject-btn');
  assert.equal(c.$('cmp-input').value, PROMPT, 'Reject restores original in input box');
  c.click('cmp-record-btn');
  await c.sleep(5);
  assert.equal(events().length, 0, 'rejected candidate cannot be recorded via stale Record button');
  assert.match(c.$('cmp-feedback').textContent, /rejected or original was restored/);

  // Fresh run -> Restore original.
  c.click('cmp-optimize-btn');
  c.click('cmp-restore-btn');
  assert.equal(c.$('cmp-input').value, PROMPT);
  assert.match(c.$('cmp-results').textContent, /Original text restored/);
  c.click('cmp-record-btn');
  await c.sleep(5);
  assert.equal(events().length, 0, 'restored candidate is not recorded');

  // Fresh run -> explicit Record optimization event records exactly one compare event.
  c.click('cmp-optimize-btn');
  c.click('cmp-record-btn');
  await c.sleep(10);
  assert.equal(events().length, 1, 'explicit Record button logs exactly one event');
  assert.equal(events()[0].platform, 'compare');
  assert.equal(events()[0].mode, 'manual');
  assert.equal(events()[0].originalText, undefined, 'storePrompts=false stores no prompt text');
});

test('compare.html: Copy optimized works via clipboard and never records events', async () => {
  const hub = makeHub({ storePrompts: false });
  const c = bootExtensionPage('src/pages/compare.html', hub);
  c.$('cmp-input').value = PROMPT;
  c.click('cmp-optimize-btn');
  const optText = c.$('cmp-optimized-out').textContent;
  c.click('cmp-copy-btn');
  await c.sleep(5);
  assert.ok(c.clipboard.includes(optText));
  assert.ok(c.clipboard.includes(PROMPT) === false, 'Copy optimized copied optimized text only');
  assert.equal((hub.store['ats.events'] || []).length, 0);
});

test('compare.html: local behavior checks, protocol copy and pasted-response comparison stay honest and local', async () => {
  const hub = makeHub({ storePrompts: false });
  const c = bootExtensionPage('src/pages/compare.html', hub);
  const BT = c.sandbox.AI.BehaviorTester;
  const events = () => hub.store['ats.events'] || [];

  // Before optimization: guard message, no network/events.
  c.click('cmp-behavior-run-btn');
  assert.match(c.$('cmp-behavior-local').innerHTML, /Enter a prompt/);

  c.$('cmp-input').value = PROMPT;
  c.click('cmp-optimize-btn');
  c.click('cmp-behavior-run-btn');

  const localHtml = c.$('cmp-behavior-local').innerHTML;
  assert.ok(localHtml.includes('PASS') || localHtml.includes('CHECK'), 'local check results rendered');
  assert.ok(localHtml.includes('never prove identical model behavior'), 'local check disclaimer rendered');
  assert.ok(c.$('cmp-behavior-protocol').textContent.includes('Settings to keep IDENTICAL on both runs'));
  assert.equal(c.$('cmp-behavior-disclaimer').textContent, BT.DISCLAIMER);

  // Copy protocol to clipboard: no event recorded.
  c.click('cmp-protocol-copy-btn');
  await c.sleep(5);
  assert.ok(c.clipboard.some((t) => t.includes('Settings to keep IDENTICAL on both runs')));

  // Empty pasted responses: guard reason rendered, disclaimer updated.
  c.$('cmp-response-a').value = '';
  c.$('cmp-response-b').value = '';
  c.click('cmp-compare-responses-btn');
  assert.match(c.$('cmp-behavior-responses').innerHTML, /cmp-note/);
  assert.equal(c.$('cmp-behavior-disclaimer').textContent, BT.DISCLAIMER);

  // Identical non-empty responses: still never claims identical model behavior.
  const resp = 'Use CSV parser functions and map rows into JSON objects for each of the 42 records.';
  c.$('cmp-response-a').value = resp;
  c.$('cmp-response-b').value = resp;
  c.click('cmp-compare-responses-btn');
  const cmpHtml = c.$('cmp-behavior-responses').innerHTML;
  assert.ok(cmpHtml.includes('does NOT prove identical model behavior'));
  assert.ok(cmpHtml.includes('never prove identical model behavior'));
  assert.equal(events().length, 0, 'behavior testing and response comparison never record optimization events');
});

test('compare.html: honors compressLogs opt-in setting from storage', async () => {
  const logLine = '2026-03-01T08:15:00Z  ERROR  ERR_CONN_FAIL  failed at /srv/app/server.js:142:9';
  const logPrompt = 'Please just inspect this log and explain the root cause.\n' + logLine + '\n' + logLine.replace('00Z', '01Z') + '\n' + logLine.replace('00Z', '02Z');

  const hubOff = makeHub({ compressLogs: false });
  const off = bootExtensionPage('src/pages/compare.html', hubOff);
  off.$('cmp-input').value = logPrompt;
  off.click('cmp-optimize-btn');
  assert.ok(off.$('cmp-optimized-out').textContent.includes('  ERROR  '), 'logs verbatim when compressLogs is false');

  const hubOn = makeHub({ compressLogs: true });
  const on = bootExtensionPage('src/pages/compare.html', hubOn);
  on.$('cmp-input').value = logPrompt;
  on.click('cmp-optimize-btn');
  assert.ok(!on.$('cmp-optimized-out').textContent.includes('  ERROR  '), 'log spacing compressed when compressLogs=true');
  assert.ok(on.$('cmp-optimized-out').textContent.includes('2026-03-01T08:15:00Z'), 'timestamps kept');
  assert.ok(on.$('cmp-explanation').innerHTML.includes('excess spacing on plain log lines'));
  assert.ok(on.$('cmp-explanation').innerHTML.includes('Optional log compression collapsed extra spacing on non-stack log lines only'));
  assert.ok(!off.$('cmp-explanation').innerHTML.includes('Optional log compression collapsed extra spacing'));
});

test('settings.html: compressLogsToggle defaults OFF, persists via change, never clobbers settings, survives reboot', () => {
  const hub = makeHub({ mode: 'both', theme: 'dark', storePrompts: false, autoDebounceMs: 450 });
  const s = bootExtensionPage('src/pages/settings.html', hub);

  assert.equal(s.$('compressLogsToggle').checked, false, 'compressLogs unchecked by default');
  s.$('compressLogsToggle').checked = true;
  s.$('compressLogsToggle').dispatchEvent({ type: 'change' });
  assert.equal(hub.store['ats.settings'].compressLogs, true);
  assert.equal(hub.store['ats.settings'].mode, 'both');
  assert.equal(hub.store['ats.settings'].autoDebounceMs, 450);
  assert.equal(hub.store['ats.settings'].storePrompts, false);

  const s2 = bootExtensionPage('src/pages/settings.html', hub);
  assert.equal(s2.$('compressLogsToggle').checked, true, 'persisted opt-in setting restored on fresh page load');
  s2.$('compressLogsToggle').checked = false;
  s2.$('compressLogsToggle').dispatchEvent({ type: 'change' });
  assert.equal(hub.store['ats.settings'].compressLogs, false);

  s2.doc.querySelector('input[name="theme"][value="light"]').click();
  assert.equal(hub.store['ats.settings'].theme, 'light');
  assert.equal(s2.doc.body.classList.contains('light'), true);
});

test('popup.html: compressLogsToggle syncs & saves, manual explanation and 6 buttons follow event-recording rules', async () => {
  const hub = makeHub({ compressLogs: false, storePrompts: false });
  const pop = bootPopup({ hub, tabUrl: 'https://chatgpt.com/' });
  await pop.sleep(10);
  const events = () => hub.store['ats.events'] || [];

  assert.equal(pop.$('compressLogsToggle').checked, false);
  pop.$('compressLogsToggle').checked = true;
  pop.$('compressLogsToggle').dispatchEvent({ type: 'change' });
  await pop.sleep(10);
  assert.equal(hub.store['ats.settings'].compressLogs, true);
  pop.$('compressLogsToggle').checked = false;
  pop.$('compressLogsToggle').dispatchEvent({ type: 'change' });
  await pop.sleep(10);
  assert.equal(hub.store['ats.settings'].compressLogs, false);

  // Master switch state never blocks local paste->optimize manual box, but test ON state.
  pop.$('manual-input').value = PROMPT;
  pop.click('manual-run-btn');
  await pop.sleep(10);
  const candidate = pop.$('manual-output').value;
  assert.notEqual(candidate, PROMPT);
  assert.ok(pop.$('manual-explanation').innerHTML.includes('ats-explain'), 'manual explanation panel rendered');
  assert.ok(pop.$('manual-est').textContent.includes('Approximate offline estimate'));
  assert.equal(events().length, 0);

  // Copy original and Copy optimized never record.
  pop.click('manual-copy-original-btn');
  await pop.sleep(10);
  assert.equal(pop.clipboard[pop.clipboard.length - 1], PROMPT);
  pop.click('manual-copy-optimized-btn');
  await pop.sleep(10);
  assert.equal(pop.clipboard[pop.clipboard.length - 1], candidate);
  assert.equal(events().length, 0, 'Copy original / Copy optimized record nothing');

  // Accept changes nothing on page, records nothing.
  pop.click('manual-accept-btn');
  assert.equal(pop.$('manual-output').value, candidate);
  assert.match(pop.$('manual-est').textContent, /Accepted/);
  assert.equal(events().length, 0);

  // Reject restores original into output and Copy optimized still copies the candidate.
  pop.click('manual-reject-btn');
  assert.equal(pop.$('manual-output').value, PROMPT);
  pop.click('manual-copy-optimized-btn');
  await pop.sleep(10);
  assert.equal(pop.clipboard[pop.clipboard.length - 1], candidate, 'Copy optimized still copies optimized candidate after Reject');
  pop.click('manual-copy-btn');
  await pop.sleep(10);
  assert.equal(events().length, 0, 'Copy result after Reject never records an optimization event');

  // Fresh run -> Restore -> Copy result records nothing.
  pop.click('manual-run-btn');
  pop.click('manual-restore-btn');
  assert.equal(pop.$('manual-input').value, PROMPT);
  assert.equal(pop.$('manual-output').value, PROMPT);
  pop.click('manual-copy-btn');
  await pop.sleep(10);
  assert.equal(events().length, 0, 'Copy result after Restore never records an optimization event');

  // Fresh run -> Copy result records ONCE (with manualFallback), subsequent copy of same result records 0 more.
  pop.click('manual-run-btn');
  pop.click('manual-copy-btn');
  await pop.sleep(20);
  assert.equal(pop.clipboard[pop.clipboard.length - 1], candidate);
  assert.equal(events().length, 1, 'Copy result records exactly 1 event for a changed manual result');
  assert.equal(events()[0].mode, 'manual');
  assert.equal(events()[0].manualFallback, true);
  assert.equal(events()[0].originalText, undefined, 'storePrompts=false stores no prompt text');

  pop.click('manual-copy-btn');
  await pop.sleep(20);
  assert.equal(events().length, 1, 'repeated Copy result of same unchanged result does not double-count');
});

test('content script (auto mode): widget explanation, non-recording copy/reject, single-event apply and restore bar', async () => {
  const sc = PLATFORM_SCENARIOS[0];
  const h = bootContentPage({
    scenario: sc,
    kind: 'textarea',
    url: sc.url,
    promptText: PROMPT,
    settings: { mode: 'auto', autoDebounceMs: 20, storePrompts: false, enabled: true, compressLogs: false }
  });

  setText(h.editor, PROMPT);
  h.editor.dispatchEvent({ type: 'input', bubbles: true });
  await h.sleep(90);

  const widget = h.doc.getElementById('ats-suggestion-widget');
  assert.ok(widget, 'auto suggestion widget shown');
  assert.equal(getText(h.editor), PROMPT, 'input untouched before Apply');
  const explainWrap = widget.querySelector('.ats-widget-explain');
  assert.ok(explainWrap && explainWrap.querySelector('.ats-explain'), 'widget shows explanation panel');
  assert.ok(widget.innerHTML.includes('ats-explain-status') && widget.innerHTML.includes('What was preserved'));
  for (const act of ['apply', 'reject', 'restore', 'copy-original', 'copy-optimized']) {
    assert.ok(widget.querySelector(`[data-act="${act}"]`), 'widget button present: ' + act);
  }

  h.clickAct(widget, 'copy-original');
  await h.sleep(10);
  assert.deepEqual(h.clipboardWrites, [PROMPT], 'Copy original copies exact original prompt');
  h.clickAct(widget, 'copy-optimized');
  await h.sleep(10);
  assert.equal(h.clipboardWrites.length, 2);
  assert.notEqual(h.clipboardWrites[1], PROMPT, 'Copy optimized copies optimized text');
  assert.equal(getText(h.editor), PROMPT, 'copy never alters page input');
  assert.equal(h.events.length, 0, 'copy actions record 0 events');

  h.clickAct(widget, 'reject');
  assert.equal(h.doc.getElementById('ats-suggestion-widget'), null, 'Reject removes widget');
  assert.equal(getText(h.editor), PROMPT);
  assert.equal(h.events.length, 0, 'Reject records 0 events');

  // Second prompt: Apply records 1 event, applied bar offers explanation + copy + restore.
  h.advanceTime(400);
  const prompt2 = 'Could you  simply   summarize the annual report for 2025 in 3 bullet points?';
  setText(h.editor, prompt2);
  h.editor.dispatchEvent({ type: 'input', bubbles: true });
  await h.sleep(90);
  const w2 = h.doc.getElementById('ats-suggestion-widget');
  assert.ok(w2, 'second suggestion widget shown');
  const opt2 = w2.querySelector('[data-act="copy-optimized"]');
  assert.ok(opt2);

  h.clickAct(w2, 'apply');
  assert.equal(h.events.length, 1, 'Apply records exactly 1 event');
  assert.notEqual(getText(h.editor), prompt2, 'Apply updates editor');
  assert.equal(h.doc.getElementById('ats-suggestion-widget'), null);

  const bar = h.doc.getElementById('ats-applied-bar');
  assert.ok(bar, 'post-apply bar shown');
  assert.ok(bar.querySelector('.ats-explain'), 'applied bar includes explanation panel');
  h.clickAct(bar, 'copy-original');
  await h.sleep(10);
  assert.equal(h.clipboardWrites[h.clipboardWrites.length - 1], prompt2);
  assert.equal(h.events.length, 1, 'copy from applied bar records no new event');

  h.clickAct(bar, 'restore-applied');
  assert.equal(getText(h.editor), prompt2, 'Restore original after Apply puts back exact prompt');
  assert.equal(h.doc.getElementById('ats-applied-bar'), null);
  assert.equal(h.events.length, 1, 'Restore does not record another event');
});

test('content script (manual mode): overlay explanation, non-recording copy/reject/restore and Approve event', async () => {
  const sc = PLATFORM_SCENARIOS[1];
  const h = bootContentPage({
    scenario: sc,
    kind: 'contenteditable',
    url: sc.url,
    promptText: PROMPT,
    settings: { mode: 'manual', autoSuggest: true, storePrompts: false, enabled: true, compressLogs: false }
  });
  assert.equal(h.doc.getElementById('ats-suggestion-widget'), null, 'no auto widget in manual mode');

  // Reject flow.
  h.sendMessage({ type: 'runManualOptimize' });
  let overlay = h.doc.getElementById('ats-compare-overlay');
  assert.ok(overlay, 'manual compare overlay shown');
  const exWrap = overlay.querySelector('.ats-compare-explain');
  assert.ok(exWrap && exWrap.querySelector('.ats-explain'), 'overlay shows explanation panel');
  assert.ok(overlay.innerHTML.includes('ats-explain-status') && overlay.innerHTML.includes('What was preserved'));
  for (const act of ['approve', 'reject', 'restore', 'copy-original', 'copy-optimized']) {
    assert.ok(overlay.querySelector(`[data-act="${act}"]`), 'overlay button present: ' + act);
  }

  h.clickAct(overlay, 'copy-original');
  h.clickAct(overlay, 'copy-optimized');
  await h.sleep(10);
  assert.equal(h.clipboardWrites.length, 2, 'both overlay copies wrote to clipboard');
  assert.equal(h.clipboardWrites[0], PROMPT);
  assert.notEqual(h.clipboardWrites[1], PROMPT);
  assert.equal(h.events.length, 0, 'overlay copy actions record nothing');
  assert.equal(getText(h.editor), PROMPT, 'overlay copy never alters editor');

  h.clickAct(overlay, 'reject');
  assert.equal(h.doc.getElementById('ats-compare-overlay'), null);
  assert.equal(getText(h.editor), PROMPT);
  assert.equal(h.events.length, 0);

  // Approve flow.
  h.sendMessage({ type: 'runManualOptimize' });
  overlay = h.doc.getElementById('ats-compare-overlay');
  h.clickAct(overlay, 'approve');
  assert.notEqual(getText(h.editor), PROMPT, 'Approve applies optimized prompt');
  assert.equal(h.events.length, 1, 'Approve records exactly 1 event');
  assert.equal(h.events[0].mode, 'manual');
  assert.equal(h.events[0].originalText, undefined, 'storePrompts=false stores no prompt text');

  // Restore via applied bar.
  const bar = h.doc.getElementById('ats-applied-bar');
  assert.ok(bar);
  h.clickAct(bar, 'restore-applied');
  assert.equal(getText(h.editor), PROMPT);
  assert.equal(h.events.length, 1);
});
