'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createBrowserSim, PLATFORM_SCENARIOS } = require('./helpers/browserSim');
const { defaultSettings } = require('./helpers/pageHarness');
const { getText } = require('./helpers/pageHarness');

const PROMPT = 'Please  just   explain how binary search trees balance themselves in 4 bullet points.';

function seedSettings(overrides) {
  return { 'ats.settings': defaultSettings(overrides), 'ats.events': [] };
}

test('E2E icon states across all 7 platforms (incl. perplexity.ai + www.perplexity.ai): ON only when enabled AND editor ready', async (t) => {
  const extraUrls = [
    { id: 'perplexity-apex', url: 'https://perplexity.ai/search?q=test', base: 'perplexity' }
  ];
  const cases = PLATFORM_SCENARIOS.map((s) => ({ id: s.id, url: s.url, scenario: s, kind: 'textarea' }))
    .concat(PLATFORM_SCENARIOS.map((s) => ({ id: s.id + '-ce', url: s.url, scenario: s, kind: 'contenteditable' })))
    .concat(extraUrls.map((x) => ({
      id: x.id,
      url: x.url,
      scenario: PLATFORM_SCENARIOS.find((s) => s.id === x.base),
      kind: 'textarea'
    })));

  const sim = createBrowserSim(seedSettings());
  sim.startBrowser();
  // Default global icon is neutral with empty badge before tab evaluation.
  assert.equal(sim.bgChrome.action.defaultEntry.badge, '');
  assert.ok(String(sim.bgChrome.action.defaultEntry.icon[16] || sim.bgChrome.action.defaultEntry.icon).includes('unsupported'));

  for (const c of cases) {
    await t.test(c.id, async () => {
      const rec = sim.createTab(c.url);
      sim.navigate(rec.id, c.url, { scenario: c.scenario, kind: c.kind, promptText: PROMPT });
      await new Promise((r) => setTimeout(r, 30));
      const st = sim.iconStateOf(rec.id);
      assert.equal(st.iconState, 'active', c.id + ' active icon');
      assert.equal(st.badge, 'ON', c.id + ' ON badge');
      assert.equal(st.badgeColor, '#16a34a', c.id + ' green badge');
      assert.ok(st.title.includes('ON / ACTIVE') && st.title.includes(c.scenario.name), c.id + ' tooltip identifies platform and ready state');
      assert.ok(!st.title.includes('generic editor fallback'), 'dedicated selector match not labeled generic');
    });
  }
});

test('E2E icon states per tab with multi-tab isolation: ON vs missing-editor ! vs unsupported neutral simultaneously', () => {
  const sim = createBrowserSim(seedSettings());
  sim.startBrowser();

  const tChat = sim.createTab('https://chatgpt.com/');
  sim.navigate(tChat.id, 'https://chatgpt.com/', { scenario: PLATFORM_SCENARIOS[0], promptText: PROMPT });

  const tClaudeEmpty = sim.createTab('https://claude.ai/new');
  sim.navigate(tClaudeEmpty.id, 'https://claude.ai/new', { scenario: PLATFORM_SCENARIOS[1], emptyPage: true });

  const tBlog = sim.createTab('https://example.com/blog');
  sim.navigate(tBlog.id, 'https://example.com/blog', { injectContent: false });

  const tAIStudio = sim.createTab('https://aistudio.google.com/prompts/9');
  sim.navigate(tAIStudio.id, 'https://aistudio.google.com/prompts/9', { scenario: PLATFORM_SCENARIOS[3], kind: 'contenteditable', promptText: PROMPT });

  assert.deepEqual(sim.iconStateOf(tChat.id).badge, 'ON');
  assert.equal(sim.iconStateOf(tChat.id).iconState, 'active');

  assert.equal(sim.iconStateOf(tClaudeEmpty.id).iconState, 'error');
  assert.equal(sim.iconStateOf(tClaudeEmpty.id).badge, '!');
  assert.equal(sim.iconStateOf(tClaudeEmpty.id).badgeColor, '#d97706', 'missing editor uses amber warning badge');
  assert.ok(sim.iconStateOf(tClaudeEmpty.id).title.includes('editor not found'));

  assert.equal(sim.iconStateOf(tBlog.id).iconState, 'unsupported');
  assert.equal(sim.iconStateOf(tBlog.id).badge, '', 'unsupported site never shows ON');
  assert.equal(sim.bgSandbox.__ATS_BG_TEST__.getTabStates()[tBlog.id].integrationStatus, 'unsupported-website');

  assert.equal(sim.iconStateOf(tAIStudio.id).badge, 'ON');

  // Typing in ChatGPT tab must not create widgets or events in any other tab.
  tChat.contentPage.editor.value = PROMPT + ' Now with more detail.';
  tChat.contentPage.editor.dispatchEvent({ type: 'input', bubbles: true });
  assert.equal(tClaudeEmpty.contentPage.sendMessage({ type: 'getCurrentPrompt' }).prompt, null);
  assert.equal(tBlog.contentPage, null);
  assert.equal(tAIStudio.contentPage.editor.textContent, PROMPT);
});

test('E2E dynamic editor appearance transitions icon from amber ! to green ON without manual refresh, and back on removal', async () => {
  const sim = createBrowserSim(seedSettings());
  sim.startBrowser();
  const rec = sim.createTab('https://gemini.google.com/app');
  const page = sim.navigate(rec.id, 'https://gemini.google.com/app', { scenario: PLATFORM_SCENARIOS[2], emptyPage: true });

  assert.equal(sim.iconStateOf(rec.id).badge, '!');
  assert.equal(sim.iconStateOf(rec.id).badgeColor, '#d97706');

  // SPA dynamically renders the rich-text composer after ~page hydration.
  const ce = PLATFORM_SCENARIOS[2].makeContentEditable(page.doc);
  page.getText && setTextHelper(ce, PROMPT);
  page.doc.body.appendChild(ce);
  page.flushMutations();
  await new Promise((r) => setTimeout(r, 220));

  assert.equal(sim.iconStateOf(rec.id).iconState, 'active', 'background icon updated by content-script status report');
  assert.equal(sim.iconStateOf(rec.id).badge, 'ON');
  assert.equal(sim.iconStateOf(rec.id).badgeColor, '#16a34a');

  // Composer removed (e.g. loading view transition): icon returns to honest editor-not-found !.
  ce.remove();
  page.flushMutations();
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(sim.iconStateOf(rec.id).badge, '!');
  assert.equal(sim.iconStateOf(rec.id).iconState, 'error');

  function setTextHelper(el, txt) { el.textContent = txt; }
});

test('E2E master switch OFF -> grey OFF on supported tabs, tears down page integrations, persists across browser restart', async () => {
  const sim = createBrowserSim(seedSettings({ mode: 'both', theme: 'light' }));
  sim.startBrowser();

  const r1 = sim.createTab('https://chatgpt.com/');
  const p1 = sim.navigate(r1.id, 'https://chatgpt.com/', { scenario: PLATFORM_SCENARIOS[0], promptText: PROMPT });
  const r2 = sim.createTab('https://claude.ai/chat/1');
  const p2 = sim.navigate(r2.id, 'https://claude.ai/chat/1', { scenario: PLATFORM_SCENARIOS[1], kind: 'contenteditable', promptText: PROMPT });
  const r3 = sim.createTab('https://example.com/');
  sim.navigate(r3.id, 'https://example.com/', { injectContent: false });

  assert.equal(sim.iconStateOf(r1.id).badge, 'ON');
  assert.equal(sim.iconStateOf(r2.id).badge, 'ON');

  // Toggle OFF via popup master switch on active tab r2 (activate it first).
  sim.activateTab(r2.id);
  const pop = sim.openPopupForActiveTab();
  assert.equal(pop.$('masterToggle').checked, true);
  pop.$('masterToggle').click(); // native checkbox click toggles checked -> false + change event
  assert.equal(pop.$('masterToggle').checked, false);

  assert.equal(sim.hub.store['ats.settings'].enabled, false, 'master OFF persisted');
  assert.equal(sim.hub.store['ats.settings'].mode, 'both', 'mode preserved');
  assert.equal(sim.hub.store['ats.settings'].theme, 'light', 'theme preserved');

  for (const rid of [r1.id, r2.id]) {
    const st = sim.iconStateOf(rid);
    assert.equal(st.iconState, 'disabled', 'disabled icon on tab ' + rid);
    assert.equal(st.badge, 'OFF');
    assert.equal(st.badgeColor, '#6b7280', 'grey badge');
  }
  assert.equal(sim.bgSandbox.__ATS_BG_TEST__.getTabStates()[r1.id].integrationStatus, 'disabled');
  assert.equal(sim.bgSandbox.__ATS_BG_TEST__.getTabStates()[r2.id].integrationStatus, 'disabled');

  assert.equal(p1.editor.listenerCount('input'), 0);
  assert.equal(p2.editor.listenerCount('input'), 0);
  assert.equal(p1.doc.getElementById('ats-optimize-btn'), null, 'manual-mode button gone on OFF');
  assert.equal(p2.doc.getElementById('ats-optimize-btn'), null);

  // Browser restart: master OFF persists in storage and cold-booted content scripts stay OFF.
  sim.restartBrowser();
  const p1After = sim.navigate(r1.id, 'https://chatgpt.com/', { scenario: PLATFORM_SCENARIOS[0], promptText: PROMPT });
  assert.equal(sim.iconStateOf(r1.id).iconState, 'disabled');
  assert.equal(sim.iconStateOf(r1.id).badge, 'OFF');
  assert.equal(p1After.editor.listenerCount('input'), 0);

  // Re-enable via popup: editor ready on p1After -> icon returns to green ON without reload.
  const pop2 = sim.openPopupForActiveTab();
  pop2.$('masterToggle').click();
  assert.equal(sim.hub.store['ats.settings'].enabled, true);
  assert.equal(sim.iconStateOf(r1.id).badge, 'ON');
  assert.equal(p1After.editor.listenerCount('input'), 1);
});

test('E2E heuristic-only match shows ON with explicit generic-fallback tooltip (never claims full adapter)', () => {
  const sim = createBrowserSim(seedSettings());
  sim.startBrowser();
  const rec = sim.createTab('https://chatgpt.com/');
  sim.navigate(rec.id, 'https://chatgpt.com/', {
    emptyPage: true,
    buildDom(doc) {
      const ta = doc.createElement('textarea');
      ta.setAttribute('placeholder', 'Message');
      ta.value = PROMPT;
      doc.body.appendChild(ta);
    }
  });
  const st = sim.iconStateOf(rec.id);
  assert.equal(st.badge, 'ON', 'extension enabled and an input box is ready');
  assert.ok(st.title.includes('generic editor fallback'), 'tooltip honestly discloses heuristic fallback');
  const tabState = sim.bgSandbox.__ATS_BG_TEST__.getTabStates()[rec.id];
  assert.equal(tabState.integrationStatus, 'fallback-generic');
  assert.equal(tabState.fallbackUsed, true);
});

test('E2E unreachable content script -> red ! badge after bounded retry -> reload restores ON', async () => {
  const sim = createBrowserSim(seedSettings());
  sim.startBrowser();

  // Simulate tab opened BEFORE extension was installed/reloaded: supported URL, no content script.
  const tab = sim.createTab('https://chat.deepseek.com/');
  sim.navigate(tab.id, 'https://chat.deepseek.com/', { injectContent: false });

  // First onUpdated complete triggers allowRetry -> transient starting neutral icon, then bounded retry.
  await new Promise((r) => setTimeout(r, 450));
  const st = sim.iconStateOf(tab.id);
  assert.equal(st.iconState, 'error', 'unreachable content script shows error icon');
  assert.equal(st.badge, '!');
  assert.equal(st.badgeColor, '#dc2626', 'red error badge');
  assert.ok(st.title.toLowerCase().includes('reload'), 'tooltip instructs user to reload tab');
  assert.equal(sim.bgSandbox.__ATS_BG_TEST__.getTabStates()[tab.id].integrationStatus, 'content-script-unreachable');

  // Reload tab (content script now injected) -> recovers to ON.
  sim.navigate(tab.id, 'https://chat.deepseek.com/', { scenario: PLATFORM_SCENARIOS[4], kind: 'contenteditable', promptText: PROMPT });
  assert.equal(sim.iconStateOf(tab.id).iconState, 'active');
  assert.equal(sim.iconStateOf(tab.id).badge, 'ON');
});

test('E2E supported -> unsupported -> supported navigation updates icon and never leaves stale ON', () => {
  const sim = createBrowserSim(seedSettings());
  sim.startBrowser();

  const tab = sim.createTab('https://www.perplexity.ai/');
  sim.navigate(tab.id, 'https://www.perplexity.ai/', { scenario: PLATFORM_SCENARIOS[6], promptText: PROMPT });
  assert.equal(sim.iconStateOf(tab.id).badge, 'ON');

  // Full navigation to unsupported external site: neutral icon + empty badge immediately (never ON).
  sim.navigate(tab.id, 'https://news.ycombinator.com/', { injectContent: false });
  const stUn = sim.iconStateOf(tab.id);
  assert.equal(stUn.iconState, 'unsupported');
  assert.equal(stUn.badge, '');
  assert.equal(sim.bgSandbox.__ATS_BG_TEST__.getTabStates()[tab.id].integrationStatus, 'unsupported-website');

  // Even if an old content-script status message arrived from the now-unloaded page, background uses senderUrl.
  // Navigate to www.deepseek.com (DeepSeek brand host but NOT auto-injected by manifest) -> neutral idle, never ON.
  sim.navigate(tab.id, 'https://www.deepseek.com/', { injectContent: false });
  const stDs = sim.iconStateOf(tab.id);
  assert.equal(stDs.iconState, 'unsupported');
  assert.equal(stDs.badge, '');
  assert.ok(stDs.title.includes('manual fallback in popup') || stDs.title.includes('Idle'), 'honest tooltip for non-injected URL');

  // Navigate back to chat.deepseek.com -> auto-injected and ON once editor found.
  sim.navigate(tab.id, 'https://chat.deepseek.com/', { scenario: PLATFORM_SCENARIOS[4], promptText: PROMPT });
  assert.equal(sim.iconStateOf(tab.id).iconState, 'active');
  assert.equal(sim.iconStateOf(tab.id).badge, 'ON');
});

test('E2E SPA route changes on supported platform keep ON state and do not leak prompt text to background', async () => {
  const sim = createBrowserSim(seedSettings());
  sim.startBrowser();
  const tab = sim.createTab('https://chatgpt.com/');
  const page = sim.navigate(tab.id, 'https://chatgpt.com/', { scenario: PLATFORM_SCENARIOS[0], promptText: PROMPT });
  assert.equal(sim.iconStateOf(tab.id).badge, 'ON');

  page.history.pushState({}, '', '/c/brand-new-chat');
  await new Promise((r) => setTimeout(r, 90));

  // Force background re-check (like tab activation / focus).
  sim.activateTab(tab.id);
  assert.equal(sim.iconStateOf(tab.id).badge, 'ON');
  assert.equal(sim.bgSandbox.__ATS_BG_TEST__.getTabStates()[tab.id].url, 'https://chatgpt.com/c/brand-new-chat');

  // Prompt text was never sent through background messages or storage events (storePrompts=false).
  const bgCalls = JSON.stringify(sim.bgChrome.action.calls);
  assert.ok(!bgCalls.includes('binary search trees'), 'prompt content never appears in action titles/badges');
  for (const ev of sim.hub.store['ats.events']) {
    assert.equal(ev.originalText, undefined);
    assert.equal(ev.optimizedText, undefined);
  }
  void getText;
});

test('E2E closing a tab clears retry timers/state without affecting other tabs', async () => {
  const sim = createBrowserSim(seedSettings());
  sim.startBrowser();
  const t1 = sim.createTab('https://claude.ai/');
  sim.navigate(t1.id, 'https://claude.ai/', { injectContent: false }); // unreachable -> pending retry
  const t2 = sim.createTab('https://claude.ai/');
  sim.navigate(t2.id, 'https://claude.ai/', { scenario: PLATFORM_SCENARIOS[1], promptText: PROMPT });

  sim.closeTab(t1.id);
  await new Promise((r) => setTimeout(r, 420)); // would have fired retry for t1
  assert.equal(sim.bgSandbox.__ATS_BG_TEST__.getTabStates()[t1.id], undefined);
  assert.equal(sim.iconStateOf(t2.id).badge, 'ON', 'other tab unaffected by closed tab timers');
});
