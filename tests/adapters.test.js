'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadExtension } = require('./helpers/loadExtension');
const { FakeDocument } = require('./helpers/fakeDom');
const { PLATFORM_SCENARIOS } = require('./helpers/pageHarness');

test('four separate adapters are registered with distinct identities and methods', () => {
  const AI = loadExtension().AI;
  const ids = ['chatgpt', 'gemini', 'claude', 'deepseek'];
  for (const id of ids) {
    const a = AI.WebsiteAdapters.adapters[id];
    assert.ok(a, id + ' adapter registered');
    assert.equal(a.id, id);
    assert.equal(typeof a.findInput, 'function');
    assert.equal(typeof a.matches, 'function');
    assert.equal(typeof a.getPlatformLabel, 'function');
  }
  assert.notEqual(AI.WebsiteAdapters.adapters.chatgpt, AI.WebsiteAdapters.adapters.gemini);
  assert.notEqual(AI.WebsiteAdapters.adapters.claude, AI.WebsiteAdapters.adapters.deepseek);
});

test('website adapters detect the four supported platforms including subdomains', () => {
  const AI = loadExtension().AI;
  assert.equal(AI.WebsiteAdapters.detect('https://chatgpt.com/').id, 'chatgpt');
  assert.equal(AI.WebsiteAdapters.detect('https://chatgpt.com/c/123').id, 'chatgpt');
  assert.equal(AI.WebsiteAdapters.detect('https://claude.ai/new').id, 'claude');
  assert.equal(AI.WebsiteAdapters.detect('https://gemini.google.com/app').id, 'gemini');
  assert.equal(AI.WebsiteAdapters.detect('https://www.deepseek.com/').id, 'deepseek');
  assert.equal(AI.WebsiteAdapters.detect('https://chat.deepseek.com/').id, 'deepseek');
  assert.equal(AI.WebsiteAdapters.detect('https://example.com/'), null);
  assert.equal(AI.WebsiteAdapters.detect('https://notchatgpt.com/'), null);
  assert.equal(AI.WebsiteAdapters.detect('https://chatgpt.com.evil.example/'), null);
  assert.equal(AI.WebsiteAdapters.detect('not-a-url'), null);
  assert.equal(AI.WebsiteAdapters.detect(''), null);
});

test('hostMatches only matches exact host or real subdomains', () => {
  const AI = loadExtension().AI;
  assert.equal(AI.WebsiteAdapters.hostMatches('deepseek.com', 'deepseek.com'), true);
  assert.equal(AI.WebsiteAdapters.hostMatches('www.deepseek.com', 'deepseek.com'), true);
  assert.equal(AI.WebsiteAdapters.hostMatches('fakedeepseek.com', 'deepseek.com'), false);
  assert.equal(AI.WebsiteAdapters.hostMatches('deepseek.com.attacker.net', 'deepseek.com'), false);
});

test('findInput prefers prompt-like visible textareas and falls back to contenteditable', () => {
  const AI = loadExtension().AI;
  const makeTextarea = (ph, visible = true, cls = '') => ({
    tagName: 'TEXTAREA',
    className: cls,
    offsetParent: visible ? {} : null,
    getClientRects() { return visible ? [1] : []; },
    getAttribute(name) { return name === 'placeholder' ? ph : null; }
  });
  const ce = {
    tagName: 'DIV',
    className: 'editor',
    isContentEditable: true,
    offsetParent: {},
    getClientRects() { return [1]; },
    getAttribute() { return null; }
  };

  // 1. Prompt-labeled textarea found
  const doc1 = {
    querySelectorAll(sel) {
      if (sel === 'textarea') return [makeTextarea('Search notes'), makeTextarea('Message ChatGPT')];
      if (sel === '[contenteditable]') return [ce];
      return [];
    }
  };
  const f1 = AI.WebsiteAdapters.findInput(doc1);
  assert.equal(f1.tagName, 'TEXTAREA');
  assert.equal(f1.getAttribute('placeholder'), 'Message ChatGPT');

  // 2. Hidden textareas skipped -> falls back to visible contenteditable
  const doc2 = {
    querySelectorAll(sel) {
      if (sel === 'textarea') return [makeTextarea('Message', false)];
      if (sel === '[contenteditable]') return [ce];
      return [];
    }
  };
  assert.equal(AI.WebsiteAdapters.findInput(doc2), ce);

  // 3. Empty document returns null
  const doc3 = { querySelectorAll() { return []; } };
  assert.equal(AI.WebsiteAdapters.findInput(doc3), null);
});

const SEVEN_IDS = ['chatgpt', 'claude', 'gemini', 'aistudio', 'deepseek', 'copilot', 'perplexity'];

test('seven dedicated adapters are registered with the full adapter contract', () => {
  const AI = loadExtension().AI;
  assert.equal(AI.Platforms.list.length, 7);
  assert.equal(Object.keys(AI.WebsiteAdapters.adapters).length, 7);
  const seen = new Set();
  for (const id of SEVEN_IDS) {
    const a = AI.WebsiteAdapters.adapters[id];
    assert.ok(a, id + ' registered');
    assert.equal(a.id, id);
    for (const m of ['matches', 'findInput', 'findInputInfo', 'getPrompt', 'extractPrompt', 'setPrompt', 'insertPrompt', 'observe', 'compatibility', 'checkCompatibility', 'getPlatformLabel', 'cleanup']) {
      assert.equal(typeof a[m], 'function', id + '.' + m + ' is a function');
    }
    assert.equal(typeof a.getPlatformLabel(), 'string');
    assert.ok(a.getPlatformLabel().length > 0);
    assert.ok(!seen.has(a));
    seen.add(a);
  }
});

test('URL boundary matching across all 7 platforms rejects lookalikes and restricts DeepSeek auto-injection', () => {
  const AI = loadExtension().AI;
  const P = AI.Platforms;
  const positives = [
    ['https://chatgpt.com/', 'chatgpt'],
    ['https://sub.chatgpt.com/x', 'chatgpt'],
    ['https://claude.ai/chat/1', 'claude'],
    ['https://gemini.google.com/app', 'gemini'],
    ['https://aistudio.google.com/prompts/new', 'aistudio'],
    ['https://chat.deepseek.com/', 'deepseek'],
    ['https://www.deepseek.com/', 'deepseek'], // family label only
    ['https://copilot.microsoft.com/', 'copilot'],
    ['https://perplexity.ai/search', 'perplexity'],
    ['https://www.perplexity.ai/', 'perplexity']
  ];
  for (const [url, id] of positives) {
    const e = P.detectFromUrl(url);
    assert.ok(e, url + ' detected');
    assert.equal(e.id, id, url + ' -> ' + id);
  }
  for (const bad of [
    'https://notchatgpt.com/', 'https://chatgpt.com.evil.example/', 'https://claude.ai.attacker.io/',
    'https://fakelaude.ai/', 'https://gemini.google.com.evil.com/', 'https://notaistudio.google.com.evil.io/',
    'https://fakedeepseek.com/', 'https://deepseek.com.evil.org/', 'https://copilot.microsoft.com.evil.net/',
    'https://fakeperplexity.ai/', 'https://perplexity.ai.evil.example/', 'https://example.com/', 'not-a-url', ''
  ]) {
    assert.equal(P.detectFromUrl(bad), null, 'must not detect: ' + bad);
    assert.equal(AI.WebsiteAdapters.detect(bad), null, 'WA.detect must not detect: ' + bad);
  }
  assert.equal(P.isInjectableUrl('https://chat.deepseek.com/'), true);
  assert.equal(P.isInjectableUrl('https://chat.deepseek.com/s/123'), true);
  assert.equal(P.isInjectableUrl('https://www.deepseek.com/'), false, 'www.deepseek.com is NOT auto-injected');
  assert.equal(P.isInjectableUrl('https://deepseek.com/'), false);
  assert.equal(P.isInjectableUrl('https://notchatgpt.com/'), false);
});

test('adapter selector matching against real-like DOM and textarea/contenteditable insertion', () => {
  const AI = loadExtension().AI;
  const WA = AI.WebsiteAdapters;
  const prompt = 'Please just summarize  the quarterly revenue numbers for Q3.';

  for (const sc of PLATFORM_SCENARIOS) {
    const a = WA.adapters[sc.id];
    for (const kind of ['textarea', 'contenteditable']) {
      const doc = new FakeDocument();
      const el = kind === 'textarea' ? sc.makeTextarea(doc) : sc.makeContentEditable(doc);
      if (!doc.contains(el)) doc.body.appendChild(el);
      if (kind === 'textarea') el.value = prompt;
      else el.textContent = prompt;

      assert.equal(a.matches(sc.url), true, sc.id + ' matches its URL');
      const found = a.findInput(doc);
      assert.equal(found, el, sc.id + ' (' + kind + ') finds expected editor');

      const info = a.findInputInfo(doc);
      assert.equal(info.selectorMatched, true, sc.id + ' (' + kind + ') matches dedicated selector');
      assert.equal(info.confidence, 'high');

      const extracted = a.getPrompt(found);
      assert.ok(extracted.includes('quarterly revenue'), sc.id + ' getPrompt extracts text');
      assert.equal(a.extractPrompt(found), extracted, 'extractPrompt alias');

      let inputEvents = 0;
      el.addEventListener('input', () => { inputEvents++; });
      const res = a.setPrompt(found, 'Summarize Q3 revenue numbers.');
      assert.equal(res.ok, true, sc.id + ' (' + kind + ') setPrompt ok (' + res.method + ')');
      assert.ok(a.getPrompt(found).includes('Summarize Q3 revenue numbers.'), sc.id + ' prompt updated');
      assert.ok(inputEvents >= 1, 'input event dispatched for framework reactivity');

      const compat = a.compatibility(doc);
      assert.equal(compat.integrated, true);
      assert.equal(compat.editorFound, true);
      assert.equal(compat.editorType, kind === 'textarea' ? 'textarea' : 'contenteditable');
      assert.equal(compat.status, 'ready');
      assert.equal(a.checkCompatibility(doc).editorFound, true);
    }
  }
});

test('adapters never modify <input>, search, login, readonly or disabled fields', () => {
  const AI = loadExtension().AI;
  const WA = AI.WebsiteAdapters;
  const unsafeBuilders = [
    ['input[type=text]', (doc) => { const e = doc.createElement('input'); e.setAttribute('type', 'text'); e.setAttribute('placeholder', 'Ask anything'); e.value = 'orig'; return e; }],
    ['input[type=password]', (doc) => { const e = doc.createElement('input'); e.setAttribute('type', 'password'); e.setAttribute('placeholder', 'Password'); e.value = 'secret'; return e; }],
    ['input[type=email]', (doc) => { const e = doc.createElement('input'); e.setAttribute('type', 'email'); e.setAttribute('placeholder', 'Email'); e.value = 'a@b.c'; return e; }],
    ['textarea[readonly]', (doc) => { const e = doc.createElement('textarea'); e.setAttribute('readonly', ''); e.setAttribute('placeholder', 'Message ChatGPT'); e.value = 'ro'; return e; }],
    ['textarea[disabled]', (doc) => { const e = doc.createElement('textarea'); e.setAttribute('disabled', ''); e.setAttribute('placeholder', 'Message ChatGPT'); e.value = 'dis'; return e; }],
    ['textarea search placeholder', (doc) => { const e = doc.createElement('textarea'); e.setAttribute('placeholder', 'Search chats'); e.value = 'q'; return e; }],
    ['div[role=search] textarea', (doc) => { const wrap = doc.createElement('div'); wrap.setAttribute('role', 'search'); const e = doc.createElement('textarea'); e.setAttribute('placeholder', 'Ask anything'); e.value = 's'; wrap.appendChild(e); doc.body.appendChild(wrap); return e; }],
    ['login form textarea', (doc) => { const form = doc.createElement('form'); const pw = doc.createElement('input'); pw.setAttribute('type', 'password'); form.appendChild(pw); const e = doc.createElement('textarea'); e.setAttribute('placeholder', 'Ask anything'); e.value = 'lf'; form.appendChild(e); doc.body.appendChild(form); return e; }],
    ['hidden textarea', (doc) => { const e = doc.createElement('textarea'); e.setAttribute('placeholder', 'Message ChatGPT'); e._hidden = true; e.offsetParent = null; e.value = 'hid'; return e; }]
  ];

  for (const id of SEVEN_IDS) {
    const a = WA.adapters[id];
    for (const [label, build] of unsafeBuilders) {
      const doc = new FakeDocument();
      const el = build(doc);
      if (!doc.contains(el)) doc.body.appendChild(el);
      const before = el.tagName === 'TEXTAREA' ? el.value : el.textContent || el.value;
      const found = a.findInput(doc);
      assert.notEqual(found, el, id + ' must NOT auto-detect ' + label);
      // Even direct setPrompt refuses input/disabled/readonly/unsupported targets.
      if (el.tagName === 'INPUT' || el.disabled || el.readOnly) {
        const res = a.setPrompt(el, 'HACKED');
        assert.equal(res.ok, false, id + ' setPrompt must refuse ' + label);
      }
      const after = el.tagName === 'TEXTAREA' ? el.value : (el.innerText || el.textContent || el.value);
      assert.equal(after, before, id + ' left ' + label + ' unchanged');
    }
  }
});

test('setEditorText supports contenteditable Range fallback when execCommand is unavailable', () => {
  const AI = loadExtension().AI;
  const doc = new FakeDocument();
  const ce = doc.createElement('div');
  ce.setAttribute('contenteditable', 'true');
  doc.body.appendChild(ce);
  ce.textContent = 'old text';
  doc.execCommand = undefined; // simulate browsers/contexts without insertText execCommand
  const res = AI.WebsiteAdapters.setEditorText(ce, 'replacement text');
  assert.equal(res.ok, true);
  assert.ok(ce.textContent.includes('replacement text'));
});

test('adapter observe() returns stoppable monitor and cleanup() disconnects observers', async () => {
  const AI = loadExtension().AI;
  const a = AI.WebsiteAdapters.adapters.chatgpt;
  const doc = new FakeDocument();
  const sandbox = loadExtension();
  // Run observe inside a vm context that has MutationObserver + document.
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');
  const ctx = vm.createContext({
    AI: sandbox.AI,
    document: doc,
    location: { href: 'https://chatgpt.com/' },
    MutationObserver: require('./helpers/fakeDom').createMutationObserverClass(doc),
    setTimeout, clearTimeout, console
  });
  ctx.window = ctx;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'adapters', 'websiteAdapters.js'), 'utf8'), ctx);
  // Re-register a fresh adapter in this context.
  const adapter = ctx.AI.WebsiteAdapters.createAdapter({ id: 't-mon', hosts: ['chatgpt.com'], selectors: [] });
  let calls = 0;
  const handle = adapter.observe(() => { calls++; }, doc);
  assert.equal(doc.activeObserverCount(), 1);
  const div = doc.createElement('div');
  div.id = 'not-ats';
  doc.body.appendChild(div);
  doc.flushMutations();
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(calls, 1, 'mutation callback fired once (debounced)');
  adapter.cleanup();
  assert.equal(handle.isStopped(), true);
  assert.equal(doc.activeObserverCount(), 0, 'observer disconnected on cleanup');
  adapter.cleanup(); // idempotent
});
