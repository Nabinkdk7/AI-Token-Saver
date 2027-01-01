'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PLATFORM_SCENARIOS,
  createSharedStorageHub,
  defaultSettings,
  bootContentPage,
  setText,
  getText
} = require('./helpers/pageHarness');

const PROMPT = 'Please  just   write a function to parse CSV rows into JSON objects for 42 records.';

function seedHub(settingsOverrides, events) {
  return createSharedStorageHub(Object.assign({
    'ats.settings': defaultSettings(settingsOverrides),
    'ats.events': events || []
  }, {}));
}

function typeIn(h, el, text) {
  setText(el || h.editor, text);
  (el || h.editor).dispatchEvent({ type: 'input', bubbles: true });
}

test('master switch OFF via storage.onChanged fully tears down page hooks; ON re-initializes cleanly without leaks', async () => {
  const hub = seedHub({ mode: 'both', autoDebounceMs: 20, theme: 'light' });
  const h = bootContentPage({ hub, scenario: PLATFORM_SCENARIOS[1], promptText: PROMPT, kind: 'contenteditable' });
  const origPush = h.unwrappedPushState;
  const origReplace = h.unwrappedReplaceState;

  assert.equal(h.sandbox.__ATS_CONTENT_TEST__.isActive(), true);
  assert.equal(h.editor.listenerCount('input'), 1);
  assert.equal(h.editor.getAttribute('data-ats-bound'), '1');
  assert.ok(h.doc.activeObserverCount() > 0, 'observer running while ON');
  assert.ok(h.winListenerCount('popstate') > 0);
  assert.notEqual(h.history.pushState, origPush, 'pushState wrapped while ON');
  assert.ok(h.doc.getElementById('ats-optimize-btn'), 'both mode shows optimize button');

  typeIn(h, h.editor, PROMPT);
  await h.sleep(90);
  assert.ok(h.doc.getElementById('ats-suggestion-widget'), 'widget visible before OFF');

  // Toggle OFF from outside this tab (popup/settings tab sharing storage hub).
  const otherChrome = hub.makeChrome();
  otherChrome.storage.local.get(['ats.settings'], (res) => {
    otherChrome.storage.local.set({ 'ats.settings': Object.assign({}, res['ats.settings'], { enabled: false }) });
  });

  assert.equal(h.sandbox.__ATS_CONTENT_TEST__.isActive(), false);
  assert.equal(h.editor.listenerCount('input'), 0, 'input listener removed on OFF');
  assert.equal(h.editor.getAttribute('data-ats-bound'), null, 'data-ats-bound marker removed');
  assert.equal(h.doc.activeObserverCount(), 0, 'MutationObserver disconnected on OFF');
  assert.equal(h.winListenerCount('popstate'), 0, 'popstate listener removed on OFF');
  assert.equal(h.winListenerCount('hashchange'), 0, 'hashchange listener removed on OFF');
  assert.equal(h.history.pushState, origPush, 'history.pushState restored on OFF');
  assert.equal(h.history.replaceState, origReplace, 'history.replaceState restored on OFF');
  assert.equal(h.doc.getElementById('ats-suggestion-widget'), null, 'suggestion widget removed on OFF');
  assert.equal(h.doc.getElementById('ats-compare-overlay'), null, 'compare overlay removed on OFF');
  assert.equal(h.doc.getElementById('ats-applied-bar'), null, 'restore bar removed on OFF');
  assert.equal(h.doc.getElementById('ats-optimize-btn'), null, 'floating optimize button removed on OFF');
  assert.equal(h.storageListenerCount, 1, 'single page-lifetime storage listener kept to hear re-enable');
  assert.equal(h.messageListenerCount, 1, 'single page-lifetime message listener kept');

  const stOff = h.sendMessage({ type: 'ats.getStatus' });
  assert.equal(stOff.state, 'disabled');
  assert.equal(stOff.enabled, false);
  assert.equal(stOff.active, false);
  assert.equal(stOff.integrationStatus, 'disabled');
  assert.equal(h.sendMessage({ type: 'getCurrentPrompt' }).prompt, null);
  assert.equal(h.sendMessage({ type: 'getCurrentPrompt' }).disabled, true);
  assert.equal(h.sendMessage({ type: 'runManualOptimize' }).ok, false);
  assert.equal(h.sendMessage({ type: 'runManualOptimize' }).reason, 'disabled');

  // Typing and DOM mutations while OFF must never trigger suggestions or widgets.
  typeIn(h, h.editor, PROMPT + ' extra');
  const extraDiv = h.doc.createElement('div');
  h.doc.body.appendChild(extraDiv);
  h.doc.flushMutations();
  await h.sleep(100);
  assert.equal(h.doc.getElementById('ats-suggestion-widget'), null, 'no auto suggestion while OFF');
  assert.equal(h.events.length, 0, 'no events recorded while OFF');

  // Repeated OFF -> ON cycles must not accumulate listeners, observers or wrappers.
  for (let cycle = 0; cycle < 4; cycle++) {
    otherChrome.storage.local.set({ 'ats.settings': Object.assign({}, hub.store['ats.settings'], { enabled: true }) });
    assert.equal(h.sandbox.__ATS_CONTENT_TEST__.isActive(), true);
    assert.equal(h.editor.listenerCount('input'), 1, 'exactly one input listener after re-enable cycle ' + cycle);
    assert.ok(h.doc.activeObserverCount() >= 1, 'monitor restarted');
    assert.notEqual(h.history.pushState, origPush);
    assert.equal(h.storageListenerCount, 1, 'no storage listener leak across cycles');
    assert.equal(h.messageListenerCount, 1, 'no message listener leak across cycles');

    otherChrome.storage.local.set({ 'ats.settings': Object.assign({}, hub.store['ats.settings'], { enabled: false }) });
    assert.equal(h.editor.listenerCount('input'), 0);
    assert.equal(h.doc.activeObserverCount(), 0);
  }

  // Settings preserved across toggles (non-clobbering partial updates).
  assert.equal(h.settings.mode, 'both');
  assert.equal(h.settings.theme, 'light');

  // Re-enable and verify real suggestion + apply works after final ON.
  otherChrome.storage.local.set({ 'ats.settings': Object.assign({}, hub.store['ats.settings'], { enabled: true }) });
  h.advanceTime(500);
  typeIn(h, h.editor, PROMPT + ' please');
  await h.sleep(90);
  const w = h.doc.getElementById('ats-suggestion-widget');
  assert.ok(w, 'auto suggestion works after final re-enable');
  h.clickAct(w, 'apply');
  assert.ok(!getText(h.editor).includes('just'));
  assert.equal(h.events.length, 1);
});

test('reload persistence: enabled=false, mode, theme and debounce survive fresh content-script boot', () => {
  const hub = seedHub({ enabled: false, mode: 'manual', theme: 'light', storePrompts: true, autoDebounceMs: 1200 });
  const h = bootContentPage({ hub, scenario: PLATFORM_SCENARIOS[2], promptText: PROMPT });
  const st = h.sendMessage({ type: 'ats.getStatus' });
  assert.equal(st.enabled, false, 'persisted OFF applies immediately on new page load');
  assert.equal(st.state, 'disabled');
  assert.equal(st.mode, 'manual');
  assert.equal(h.doc.getElementById('ats-optimize-btn'), null);
  assert.equal(h.editor.listenerCount('input'), 0);

  // Enable from another context (simulates Settings page or another tab).
  const other = hub.makeChrome();
  other.storage.local.get(['ats.settings'], (res) => {
    other.storage.local.set({ 'ats.settings': Object.assign({}, res['ats.settings'], { enabled: true }) });
  });
  assert.equal(h.sendMessage({ type: 'ats.getStatus' }).state, 'active');
  assert.equal(h.sendMessage({ type: 'ats.getStatus' }).mode, 'manual');
  assert.ok(h.doc.getElementById('ats-optimize-btn'), 'persisted manual mode respected after re-enable');
  assert.equal(h.settings.autoDebounceMs, 1200, 'debounce preserved');
  assert.equal(h.settings.theme, 'light', 'theme preserved');
});

test('dynamic editor replacement: stale editor unbound, new editor bound, widgets and lookups track new editor', async () => {
  const h = bootContentPage({
    scenario: PLATFORM_SCENARIOS[0],
    kind: 'contenteditable',
    promptText: PROMPT,
    settings: { mode: 'both', autoDebounceMs: 20 }
  });
  const edA = h.editor;
  assert.equal(edA.listenerCount('input'), 1);

  // Replace editor A with editor B in a new React/SPA subtree.
  edA.parentNode.removeChild(edA);
  const edB = PLATFORM_SCENARIOS[0].makeContentEditable(h.doc);
  setText(edB, 'Could you  simply   explain closures in JavaScript with 2 examples?');
  h.doc.body.appendChild(edB);
  h.doc.flushMutations();
  await h.sleep(220); // adapter observeDebounceMs = 150

  assert.equal(edA.listenerCount('input'), 0, 'old editor input listener removed');
  assert.equal(edA.getAttribute('data-ats-bound'), null, 'old editor marker cleaned');
  assert.equal(edB.listenerCount('input'), 1, 'new editor bound exactly once');
  assert.equal(edB.getAttribute('data-ats-bound'), '1');
  assert.equal(h.sendMessage({ type: 'getCurrentPrompt' }).prompt, getText(edB), 'status tracks new editor');
  assert.equal(h.sendMessage({ type: 'ats.getStatus' }).inputFound, true);

  // Events on detached editor A are ignored.
  typeIn(h, edA, 'SHOULD NOT BE READ');
  assert.equal(h.sendMessage({ type: 'getCurrentPrompt' }).prompt, getText(edB));

  // Manual optimize uses new editor B.
  h.sendMessage({ type: 'runManualOptimize' });
  const overlay = h.doc.getElementById('ats-compare-overlay');
  assert.ok(overlay);
  assert.ok(overlay.querySelector('#ats-compare-original').value.includes('closures in JavaScript'));
  h.clickAct(overlay, 'approve');
  assert.ok(getText(edB).length > 0);
  assert.equal(getText(edA), 'SHOULD NOT BE READ', 'detached old editor never written to');

  // Remove all editors -> honest editor-not-found, unbound listeners.
  await new Promise((r) => setTimeout(r, 320));
  edB.remove();
  h.doc.flushMutations();
  await h.sleep(220);
  assert.equal(edB.listenerCount('input'), 0, 'removed editor unbound');
  const stMissing = h.sendMessage({ type: 'ats.getStatus' });
  assert.equal(stMissing.inputFound, false);
  assert.equal(stMissing.integrationStatus, 'editor-not-found');

  // New editor appears dynamically -> rebinds without page reload.
  const edC = PLATFORM_SCENARIOS[0].makeTextarea(h.doc);
  setText(edC, PROMPT);
  h.doc.body.appendChild(edC);
  h.doc.flushMutations();
  await h.sleep(220);
  assert.equal(edC.listenerCount('input'), 1, 'editor added later in session is bound');
  assert.equal(h.sendMessage({ type: 'getCurrentPrompt' }).prompt, PROMPT);
});

test('SPA pushState / replaceState / popstate navigation hides stale widgets, updates URL and adapter binding', async () => {
  const hub = seedHub({ mode: 'both', autoDebounceMs: 20 });
  const h = bootContentPage({ hub, scenario: PLATFORM_SCENARIOS[0], url: 'https://chatgpt.com/c/first', promptText: PROMPT });
  typeIn(h, h.editor, PROMPT);
  await h.sleep(90);
  assert.ok(h.doc.getElementById('ats-suggestion-widget'), 'widget visible on first chat');

  // Same-document route change via wrapped pushState.
  h.history.pushState({ chat: 'second' }, '', '/c/second');
  assert.equal(h.location.pathname, '/c/second');
  await h.sleep(120); // navTimer 50ms
  assert.equal(h.doc.getElementById('ats-suggestion-widget'), null, 'stale suggestion hidden after navigation');
  assert.equal(h.doc.getElementById('ats-applied-bar'), null);
  assert.equal(h.sendMessage({ type: 'ats.getStatus' }).url, 'https://chatgpt.com/c/second');
  assert.equal(h.sandbox.__ATS_CONTENT_TEST__.isActive(), true, 'SPA navigation keeps extension active');

  // popstate route change back.
  h.setLocation('https://chatgpt.com/c/first');
  h.fireWindowEvent('popstate');
  await h.sleep(120);
  assert.equal(h.sendMessage({ type: 'ats.getStatus' }).url, 'https://chatgpt.com/c/first');
  assert.equal(h.winListenerCount('popstate'), 2, 'one content controller listener + one dom monitor listener (no duplicates)');
});

test('SPA same-document platform-host switch re-detects adapter and cleans previous adapter monitor', async () => {
  const h = bootContentPage({ scenario: PLATFORM_SCENARIOS[0], url: 'https://chatgpt.com/', promptText: PROMPT });
  assert.equal(h.sendMessage({ type: 'getPlatform' }).platform, 'chatgpt');

  // Simulate host-level same-document transition (e.g. test harness changing location + popstate).
  const nextEd = PLATFORM_SCENARIOS[1].makeContentEditable(h.doc);
  h.doc.body.appendChild(nextEd);
  h.editor.remove();
  setText(nextEd, PROMPT);
  h.setLocation('https://claude.ai/chat/123');
  h.fireWindowEvent('popstate');
  await h.sleep(200);

  assert.equal(h.sendMessage({ type: 'getPlatform' }).platform, 'claude', 'adapter re-detected on navigation');
  assert.equal(h.sendMessage({ type: 'ats.getStatus' }).platform, 'claude');
  assert.equal(nextEd.listenerCount('input'), 1);
  assert.ok(h.doc.activeObserverCount() <= 2, 'observers not accumulating across adapter switches');
});

test('multi-tab isolation with shared storage: prompts stay local to their tab, master switch syncs globally', async () => {
  const hub = seedHub({ mode: 'auto', autoDebounceMs: 20 });
  const t1 = bootContentPage({ hub, scenario: PLATFORM_SCENARIOS[0], url: 'https://chatgpt.com/', promptText: PROMPT });
  const t2 = bootContentPage({ hub, scenario: PLATFORM_SCENARIOS[4], url: 'https://chat.deepseek.com/', promptText: PROMPT });

  assert.equal(t1.sendMessage({ type: 'getPlatform' }).platform, 'chatgpt');
  assert.equal(t2.sendMessage({ type: 'getPlatform' }).platform, 'deepseek');

  typeIn(t1, t1.editor, PROMPT);
  await t1.sleep(90);
  assert.ok(t1.doc.getElementById('ats-suggestion-widget'), 'tab 1 shows its suggestion');
  assert.equal(t2.doc.getElementById('ats-suggestion-widget'), null, 'tab 2 has NO widget from tab 1 typing');

  t1.clickAct(t1.doc.getElementById('ats-suggestion-widget'), 'apply');
  assert.notEqual(getText(t1.editor), PROMPT);
  assert.equal(getText(t2.editor), PROMPT, 'tab 2 input never modified by tab 1 action');
  assert.equal(t1.events.length, 1);
  assert.equal(t1.events[0].platform, 'chatgpt');

  // Global master switch OFF reaches both tabs and tears down both.
  const controller = hub.makeChrome();
  controller.storage.local.get(['ats.settings'], (res) => {
    controller.storage.local.set({ 'ats.settings': Object.assign({}, res['ats.settings'], { enabled: false }) });
  });
  assert.equal(t1.sendMessage({ type: 'ats.getStatus' }).state, 'disabled');
  assert.equal(t2.sendMessage({ type: 'ats.getStatus' }).state, 'disabled');
  assert.equal(t1.doc.getElementById('ats-applied-bar'), null, 'applied restore bar cleaned on OFF');
  assert.equal(t2.editor.listenerCount('input'), 0);

  // Shared aggregate event log is shared across tabs (one profile), with correct per-tab platform ids.
  controller.storage.local.set({ 'ats.settings': Object.assign({}, hub.store['ats.settings'], { enabled: true }) });
  t2.advanceTime(500);
  t2.editor.dispatchEvent({ type: 'input', bubbles: true });
  await t2.sleep(90);
  assert.ok(t2.doc.getElementById('ats-suggestion-widget'));
  t2.clickAct(t2.doc.getElementById('ats-suggestion-widget'), 'apply');
  assert.equal(t2.events.length, 2, 'both tabs append to the shared event log');
  assert.deepEqual(t2.events.map((e) => e.platform).sort(), ['chatgpt', 'deepseek']);
});

test('keyboard/send safety and pagehide cleanup remove all remaining page-lifetime subscriptions', () => {
  const hub = seedHub({ mode: 'manual', autoDebounceMs: 20 });
  const h = bootContentPage({ hub, scenario: PLATFORM_SCENARIOS[0], promptText: PROMPT });
  assert.equal(h.editor.listenerCount('keydown'), 0, 'never intercepts Enter or send keystrokes');
  assert.equal((h.doc._listeners.keydown || []).length, 0, 'no document keydown interceptor');
  assert.equal(h.sendMessage({ type: 'ats.getStatus' }).inputFound, true);

  // Simulate full page unload / navigation away.
  h.fireWindowEvent('pagehide');

  assert.equal(h.sandbox.__ATS_CONTENT_TEST__.isActive(), false);
  assert.equal(h.storageListenerCount, 0, 'storage.onChanged listener removed on pagehide');
  assert.equal(h.messageListenerCount, 0, 'runtime.onMessage listener removed on pagehide');
  assert.equal(h.editor.listenerCount('input'), 0, 'input listeners removed on pagehide');
  assert.equal(h.doc.activeObserverCount(), 0, 'observers disconnected on pagehide');
  assert.equal(h.winListenerCount('popstate'), 0, 'popstate removed on pagehide');
  assert.equal(h.doc.getElementById('ats-optimize-btn'), null);
  assert.equal(h.history.pushState, h.unwrappedPushState, 'history.pushState unwrapped on pagehide');
});
