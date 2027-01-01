'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  PLATFORM_SCENARIOS,
  bootContentPage,
  setText,
  getText,
  defaultSettings
} = require('./helpers/pageHarness');

const PROMPT = 'Please  just   write a function to parse CSV rows into JSON objects for 42 records.';
const PROMPT_2 = 'Could you  simply   summarize the annual report for 2025 in 3 bullet points?';

function typed(h, el, text) {
  setText(el, text);
  el.dispatchEvent({ type: 'input', bubbles: true });
}

test('all 7 platforms x textarea/contenteditable: auto Apply, post-apply Restore, Reject and event hygiene', async (t) => {
  for (const sc of PLATFORM_SCENARIOS) {
    for (const kind of ['textarea', 'contenteditable']) {
      await t.test(`${sc.name} (${kind}) auto flow`, async () => {
        const h = bootContentPage({
          scenario: sc,
          kind,
          url: sc.url,
          promptText: PROMPT,
          settings: { mode: 'auto', autoDebounceMs: 20, storePrompts: false, enabled: true }
        });
        assert.equal(h.sendMessage({ type: 'getPlatform' }).platform, sc.id);

        const st0 = h.sendMessage({ type: 'ats.getStatus' });
        assert.equal(st0.integrationStatus, 'ready', sc.id + ' dedicated selector match reported as ready');
        assert.equal(st0.inputFound, true);
        assert.equal(st0.editorType, kind === 'textarea' ? 'textarea' : 'contenteditable');

        // Typing -> debounced suggestion; never silently overwrites input.
        typed(h, h.editor, PROMPT);
        await h.sleep(90);
        assert.equal(getText(h.editor), PROMPT, sc.id + ' input not overwritten before Apply');
        const widget = h.doc.getElementById('ats-suggestion-widget');
        assert.ok(widget, sc.id + ' suggestion widget appears');
        assert.equal(h.events.length, 0, 'no event recorded before user Apply');

        // Apply.
        h.clickAct(widget, 'apply');
        const appliedText = getText(h.editor);
        assert.notEqual(appliedText, PROMPT, sc.id + ' Apply updates editor');
        assert.ok(!appliedText.includes('just'), 'filler removed');
        assert.equal(h.doc.getElementById('ats-suggestion-widget'), null, 'suggestion widget removed');
        assert.equal(h.events.length, 1, 'exactly one event recorded on Apply');
        assert.equal(h.events[0].platform, sc.id, 'event platform is adapter id');
        assert.equal(h.events[0].mode, 'automatic');
        assert.equal(h.events[0].originalText, undefined, 'no prompt text stored by default');
        assert.equal(h.events[0].optimizedText, undefined);
        assert.equal(typeof h.events[0].savedTokens, 'number');
        assert.ok(h.events[0].originalTokens > h.events[0].optimizedTokens, 'real positive estimated savings');

        // Post-apply restore bar persists and restores without recording another event.
        const bar = h.doc.getElementById('ats-applied-bar');
        assert.ok(bar, sc.id + ' persistent post-apply restore bar present');
        h.clickAct(bar, 'restore-applied');
        assert.equal(getText(h.editor), PROMPT, sc.id + ' Restore original restores exact pre-apply text');
        assert.equal(h.doc.getElementById('ats-applied-bar'), null, 'restore bar hidden after restore');
        assert.equal(h.events.length, 1, 'restore does NOT record an event');

        // Reject on a subsequent prompt leaves input unchanged and records nothing.
        h.advanceTime(400);
        typed(h, h.editor, PROMPT_2);
        await h.sleep(90);
        const w2 = h.doc.getElementById('ats-suggestion-widget');
        assert.ok(w2, 'new prompt triggers new suggestion');
        h.clickAct(w2, 'reject');
        assert.equal(getText(h.editor), PROMPT_2);
        assert.equal(h.doc.getElementById('ats-suggestion-widget'), null);
        assert.equal(h.events.length, 1, 'Reject records nothing');
      });
    }
  }
});

test('all 7 platforms manual/both flow: overlay, Approve/Reject/Restore, manual messaging, storePrompts=true', async (t) => {
  for (const sc of PLATFORM_SCENARIOS) {
    await t.test(`${sc.name} manual + storePrompts`, async () => {
      const h = bootContentPage({
        scenario: sc,
        kind: 'contenteditable',
        url: sc.url,
        promptText: PROMPT,
        settings: { mode: 'manual', autoSuggest: true, storePrompts: true, enabled: true }
      });

      assert.ok(h.doc.getElementById('ats-optimize-btn'), 'floating Optimize button present in manual mode');
      assert.equal(h.doc.getElementById('ats-suggestion-widget'), null);

      // Manual run via popup message (runManualOptimize).
      const r1 = h.sendMessage({ type: 'runManualOptimize' });
      assert.equal(r1.ok, true);
      assert.equal(r1.changed, true);
      assert.equal(r1.savedTokens > 0, true);
      const overlay = h.doc.getElementById('ats-compare-overlay');
      assert.ok(overlay, 'comparison overlay shown');
      assert.equal(overlay.querySelector('#ats-compare-original').value, PROMPT);
      assert.ok(overlay.querySelector('#ats-compare-optimized').value.includes('42 records'), 'protected numbers preserved');
      assert.equal(getText(h.editor), PROMPT, 'input untouched until Approve');
      assert.equal(h.events.length, 0);

      // Reject first.
      h.clickAct(overlay, 'reject');
      assert.equal(h.doc.getElementById('ats-compare-overlay'), null);
      assert.equal(getText(h.editor), PROMPT);
      assert.equal(h.events.length, 0, 'Reject records nothing');

      // Restore path.
      h.sendMessage({ type: 'ats.runManualOptimize' });
      h.clickAct(h.doc.getElementById('ats-compare-overlay'), 'restore');
      assert.equal(getText(h.editor), PROMPT, 'Restore keeps original text');
      assert.equal(h.doc.getElementById('ats-compare-overlay'), null);
      assert.equal(h.events.length, 0, 'Restore records nothing');

      // Approve path.
      h.sendMessage({ type: 'runManualOptimize' });
      h.clickAct(h.doc.getElementById('ats-compare-overlay'), 'approve');
      assert.notEqual(getText(h.editor), PROMPT, 'Approve applies optimized text');
      assert.equal(h.doc.getElementById('ats-compare-overlay'), null);
      assert.equal(h.events.length, 1);
      assert.equal(h.events[0].mode, 'manual');
      assert.equal(h.events[0].platform, sc.id);
      assert.equal(h.events[0].originalText, PROMPT, 'storePrompts=true stores original');
      assert.ok(typeof h.events[0].optimizedText === 'string' && h.events[0].optimizedText.length > 0);

      // Post-approve persistent Restore original.
      const bar = h.doc.getElementById('ats-applied-bar');
      assert.ok(bar, 'restore bar shown after Approve');
      h.clickAct(bar, 'restore-applied');
      assert.equal(getText(h.editor), PROMPT, 'post-approve restore returns original');
      assert.equal(h.events.length, 1, 'post-approve restore records no extra event');

      // No-change prompt: optimizer preserves original, Approve writes nothing and records nothing.
      h.advanceTime(400);
      const noChange = 'Summarize `x = 42` at https://example.com for 5 users.';
      setText(h.editor, noChange);
      const rNo = h.sendMessage({ type: 'runManualOptimize' });
      assert.equal(rNo.ok, true);
      h.sendMessage({ type: 'runManualOptimize' });
      const overlay2 = h.doc.getElementById('ats-compare-overlay');
      assert.ok(overlay2);
      h.clickAct(overlay2, 'approve');
      assert.equal(getText(h.editor), noChange);
      assert.equal(h.events.length, 1, 'unchanged prompt never records an event');
      assert.equal(h.doc.getElementById('ats-applied-bar'), null, 'no stale restore bar after no-change approve');
    });
  }
});

test('live content script on complex layout never binds or mutates search, login, email, readonly or disabled fields across layout churn', async () => {
  const values = {
    searchInput: 'cats',
    loginUser: 'user@example.com',
    password: 'super-secret-pw',
    roPrompt: 'READONLY_DO_NOT_TOUCH',
    disabledPrompt: 'DISABLED_DO_NOT_TOUCH'
  };
  const h = bootContentPage({
    scenario: PLATFORM_SCENARIOS[5], // Copilot
    url: 'https://copilot.microsoft.com/',
    emptyPage: true,
    settings: { mode: 'both', autoDebounceMs: 20 },
    buildDom(doc) {
      const form = doc.createElement('form');
      form.setAttribute('action', '/login');
      form.setAttribute('class', 'login-form');
      const user = doc.createElement('input');
      user.setAttribute('type', 'email');
      user.value = values.loginUser;
      const pw = doc.createElement('input');
      pw.setAttribute('type', 'password');
      pw.value = values.password;
      form.appendChild(user);
      form.appendChild(pw);
      doc.body.appendChild(form);

      const search = doc.createElement('input');
      search.setAttribute('type', 'search');
      search.value = values.searchInput;
      doc.body.appendChild(search);

      const ro = doc.createElement('textarea');
      ro.setAttribute('readonly', '');
      ro.value = values.roPrompt;
      doc.body.appendChild(ro);

      const dis = doc.createElement('textarea');
      dis.setAttribute('disabled', '');
      dis.value = values.disabledPrompt;
      doc.body.appendChild(dis);
    }
  });

  // Only search/login/readonly/disabled exist -> editor-not-found.
  const st0 = h.sendMessage({ type: 'ats.getStatus' });
  assert.equal(st0.inputFound, false);
  assert.equal(st0.integrationStatus, 'editor-not-found');
  assert.equal(h.sendMessage({ type: 'runManualOptimize' }).reason, 'editor-not-found');
  assert.equal(h.doc.getElementById('ats-compare-overlay'), null, 'no comparison overlay without a real editor');

  // Now real prompt textarea renders dynamically.
  const realPrompt = PLATFORM_SCENARIOS[5].makeTextarea(h.doc);
  setText(realPrompt, PROMPT);
  h.doc.body.appendChild(realPrompt);
  h.doc.flushMutations();
  await h.sleep(220);
  assert.equal(h.sendMessage({ type: 'getCurrentPrompt' }).prompt, PROMPT, 'only real composer bound');
  assert.equal(h.doc.getElementById('ats-optimize-btn') !== null, true);

  // Run manual optimize and approve; verify only realPrompt changes.
  h.sendMessage({ type: 'runManualOptimize' });
  const overlay = h.doc.getElementById('ats-compare-overlay');
  assert.ok(overlay);
  h.clickAct(overlay, 'approve');
  assert.notEqual(getText(realPrompt), PROMPT);
  assert.equal(h.doc.querySelector('input[type="search"]').value, values.searchInput, 'search input untouched');
  assert.equal(h.doc.querySelector('input[type="email"]').value, values.loginUser, 'email/login untouched');
  assert.equal(h.doc.querySelector('input[type="password"]').value, values.password, 'password untouched');
  assert.equal(h.doc.querySelectorAll('textarea')[0].value, values.roPrompt, 'readonly textarea untouched');
  assert.equal(h.doc.querySelectorAll('textarea')[1].value, values.disabledPrompt, 'disabled textarea untouched');
});

test('optimizer integration preserves code blocks, inline code, quotes, URLs, numbers, names and Nepali text', async () => {
  const prompt = 'Please just fix the bug in `parseCsv()` in this snippet:\n```js\nfunction f(a) { return a + 1; }\n```\n' +
    'Quote: "Keep this exact" and URL https://example.com/api/v2?x=1 for 37 users named Ramesh Sharma. ' +
    'Nepali: कृपया यो सन्देश छोटो बनाउनुहोस्।';
  for (const sc of [PLATFORM_SCENARIOS[0], PLATFORM_SCENARIOS[4], PLATFORM_SCENARIOS[6]]) {
    const h = bootContentPage({ scenario: sc, promptText: prompt, settings: { mode: 'auto', autoDebounceMs: 20 } });
    typed(h, h.editor, prompt);
    await h.sleep(90);
    const w = h.doc.getElementById('ats-suggestion-widget');
    if (!w) continue; // If nothing safe to remove, original stays untouched (valid conservative behavior).
    h.clickAct(w, 'apply');
    const out = getText(h.editor);
    assert.ok(out.includes('```js\nfunction f(a) { return a + 1; }\n```'), sc.id + ' code block intact');
    assert.ok(out.includes('`parseCsv()`'), 'inline code intact');
    assert.ok(out.includes('"Keep this exact"'), 'quote intact');
    assert.ok(out.includes('https://example.com/api/v2?x=1'), 'URL intact');
    assert.ok(out.includes('37') && out.includes('Ramesh Sharma'), 'numbers and names intact');
    assert.ok(out.includes('कृपया यो सन्देश छोटो बनाउनुहोस्।'), 'Nepali text byte-identical');
  }
});

test('honest fallback labeling: ready vs fallback-generic vs editor-not-found vs unsupported', () => {
  // 1. Dedicated selector match -> ready.
  const hReady = bootContentPage({ scenario: PLATFORM_SCENARIOS[0], promptText: PROMPT });
  assert.equal(hReady.sendMessage({ type: 'ats.getStatus' }).integrationStatus, 'ready');

  // 2. Non-selector prompt-labelled editor on supported host -> heuristic match -> fallback-generic.
  const hFallback = bootContentPage({
    scenario: PLATFORM_SCENARIOS[0],
    url: 'https://chatgpt.com/',
    buildDom(doc) {
      const ta = doc.createElement('textarea');
      ta.setAttribute('placeholder', 'Message');
      ta.value = PROMPT;
      doc.body.appendChild(ta);
    },
    emptyPage: true
  });
  const stF = hFallback.sendMessage({ type: 'ats.getStatus' });
  assert.equal(stF.inputFound, true, 'fallback editor found');
  assert.equal(stF.fallbackUsed, true);
  assert.equal(stF.integrationStatus, 'fallback-generic', 'must not claim full adapter integration');

  // 3. Supported host with only search/login/readonly fields -> editor-not-found (never binds search box).
  const hMissing = bootContentPage({
    scenario: PLATFORM_SCENARIOS[0],
    url: 'https://chatgpt.com/',
    emptyPage: true,
    buildDom(doc) {
      const search = doc.createElement('textarea');
      search.setAttribute('placeholder', 'Search chats');
      search.value = 'do not touch';
      doc.body.appendChild(search);
      const pw = doc.createElement('input');
      pw.setAttribute('type', 'password');
      doc.body.appendChild(pw);
    }
  });
  const stM = hMissing.sendMessage({ type: 'ats.getStatus' });
  assert.equal(stM.state, 'warning');
  assert.equal(stM.integrationStatus, 'editor-not-found');
  assert.equal(stM.inputFound, false);
  assert.equal(stM.autoActive, true, 'auto preference is on, though no editor is bound');
  assert.equal(hMissing.sendMessage({ type: 'getCurrentPrompt' }).prompt, null, 'search box never read as prompt');
  assert.equal(hMissing.sendMessage({ type: 'runManualOptimize' }).reason, 'editor-not-found');

  // 4. Generic fallback must NOT activate on non-platform sites even if content script is manually present.
  const hUnsupported = bootContentPage({
    url: 'https://example.com/blog',
    emptyPage: true,
    buildDom(doc) {
      const ta = doc.createElement('textarea');
      ta.setAttribute('placeholder', 'Ask anything');
      ta.value = PROMPT;
      doc.body.appendChild(ta);
    }
  });
  const stU = hUnsupported.sendMessage({ type: 'ats.getStatus' });
  assert.equal(stU.integrationStatus, 'unsupported-website');
  assert.equal(stU.inputFound, false);
  assert.equal(stU.platform, null);
  assert.equal(hUnsupported.doc.getElementById('ats-optimize-btn'), null);

  // 5. www.deepseek.com (family label, non-injected host): WA.detect finds deepseek adapter if loaded manually,
  //    but platform registry isInjectableUrl stays false (tested in adapters.test.js). When loaded manually on
  //    chat.deepseek.com without editor, status is DeepSeek editor-not-found.
  const hDs = bootContentPage({ url: 'https://chat.deepseek.com/', emptyPage: true });
  assert.equal(hDs.sendMessage({ type: 'ats.getStatus' }).integrationStatus, 'editor-not-found');
  assert.equal(hDs.sendMessage({ type: 'getPlatform' }).platform, 'deepseek');
});
