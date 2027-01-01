'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createChromeMock, contentScriptFiles } = require('./helpers/loadExtension');

const SRC = path.join(__dirname, '..', 'src');
const SCRIPTS = contentScriptFiles();

class FakeElement {
  constructor(tagName) {
    this.tagName = (tagName || 'div').toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.attributes = {};
    this.value = '';
    this.textContent = '';
    this.innerText = '';
    this.isContentEditable = false;
    this.offsetParent = {};
    this.className = '';
    this.id = '';
    this._qs = {};
    this._innerHTML = '';
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    this._innerHTML = String(v);
    this._qs['#ats-compare-original'] = { value: '' };
    this._qs['#ats-compare-optimized'] = { value: '' };
  }
  querySelector(sel) {
    if (!this._qs[sel]) this._qs[sel] = { value: '' };
    return this._qs[sel];
  }
  querySelectorAll() { return []; }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    if (child.id) this._byId = (this._byId || {}), this._byId[child.id] = child;
    return child;
  }
  removeChild(child) {
    this.children = this.children.filter((c) => c !== child);
    child.parentNode = null;
    return child;
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener() {}
  dispatchEvent(ev) {
    ev.target = ev.target || this;
    (this.listeners[ev.type] || []).forEach((fn) => fn(ev));
    return true;
  }
  clickWithAct(act) {
    const fakeBtn = { getAttribute: (k) => (k === 'data-act' ? act : null), closest: () => fakeBtn };
    (this.listeners.click || []).forEach((fn) => fn({ target: fakeBtn }));
  }
  getClientRects() { return [1]; }
}

function createFakeDocument(textarea) {
  const body = new FakeElement('body');
  if (textarea) body.appendChild(textarea);
  const byId = (root, id) => {
    if (root.id === id) return root;
    for (const c of root.children || []) {
      const found = byId(c, id);
      if (found) return found;
    }
    return null;
  };
  return {
    readyState: 'complete',
    body,
    documentElement: body,
    createElement(tag) { return new FakeElement(tag); },
    addEventListener() {},
    querySelectorAll(sel) {
      if (sel === 'textarea') return textarea ? [textarea] : [];
      if (sel === '[contenteditable]') return [];
      return [];
    },
    getElementById(id) { return byId(body, id); }
  };
}

function bootContentScript({ mode, storePrompts, promptText }) {
  const chrome = createChromeMock({
    'ats.settings': {
      mode,
      autoDebounceMs: 30,
      autoSuggest: true,
      showComparison: true,
      storePrompts: !!storePrompts,
      theme: 'dark',
      enabled: true
    }
  });
  chrome.runtime = {
    onMessage: {
      listeners: [],
      addListener(fn) { this.listeners.push(fn); }
    }
  };

  const textarea = new FakeElement('textarea');
  textarea.setAttribute('placeholder', 'Message ChatGPT');
  textarea.value = promptText;

  const doc = createFakeDocument(textarea);
  const sandbox = {
    console,
    chrome,
    document: doc,
    location: { href: 'https://chatgpt.com/', origin: 'https://chatgpt.com' },
    URL,
    Date,
    Math,
    JSON,
    Event: function Event(type) { return { type }; },
    setTimeout,
    clearTimeout,
    MutationObserver: function () { this.observe = () => {}; }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const rel of SCRIPTS) {
    vm.runInContext(fs.readFileSync(path.join(SRC, rel), 'utf8'), sandbox, { filename: rel });
  }

  function sendMessage(msg) {
    let resp = null;
    for (const fn of chrome.runtime.onMessage.listeners) {
      fn(msg, {}, (r) => { resp = r; });
    }
    return resp;
  }

  return { chrome, doc, textarea, sendMessage };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const LONG_PROMPT = 'Please  just   write a function to parse CSV rows into JSON objects for 42 records.';

test('Automatic mode suggests without overwriting, applies only on click, and records aggregate-only events', async () => {
  const { chrome, doc, textarea } = bootContentScript({ mode: 'auto', storePrompts: false, promptText: LONG_PROMPT });
  textarea.dispatchEvent({ type: 'input' });
  await sleep(100); // wait past debounce

  assert.equal(textarea.value, LONG_PROMPT, 'Automatic mode must NEVER overwrite input silently');
  const widget = doc.getElementById('ats-suggestion-widget');
  assert.ok(widget, 'suggestion widget shown');
  assert.equal(chrome._store['ats.events'] || undefined, undefined, 'no event recorded before Apply');

  widget.clickWithAct('apply');
  assert.notEqual(textarea.value, LONG_PROMPT, 'Apply replaces input with optimized text');
  assert.ok(!/just/.test(textarea.value));
  assert.equal(doc.getElementById('ats-suggestion-widget'), null, 'widget removed after apply');

  const events = chrome._store['ats.events'] || [];
  assert.equal(events.length, 1, 'exactly one event recorded');
  assert.equal(events[0].platform, 'chatgpt');
  assert.equal(events[0].originalText, undefined, 'prompt text NOT stored by default');
  assert.equal(events[0].optimizedText, undefined, 'prompt text NOT stored by default');
  assert.equal(typeof events[0].originalTokens, 'number');
});

test('Automatic mode Reject and Restore leave or restore the original text', async () => {
  const { chrome, doc, textarea } = bootContentScript({ mode: 'auto', storePrompts: false, promptText: LONG_PROMPT });
  textarea.dispatchEvent({ type: 'input' });
  await sleep(100);

  let widget = doc.getElementById('ats-suggestion-widget');
  assert.ok(widget);
  widget.clickWithAct('reject');
  assert.equal(textarea.value, LONG_PROMPT, 'Reject leaves original text');
  assert.equal((chrome._store['ats.events'] || []).length, 0, 'Reject records nothing');

  // Trigger another suggestion and use Restore original before applying
  textarea.value = LONG_PROMPT + ' Also explain.';
  textarea.dispatchEvent({ type: 'input' });
  await sleep(100);
  widget = doc.getElementById('ats-suggestion-widget');
  assert.ok(widget);
  widget.clickWithAct('restore');
  assert.equal(textarea.value, LONG_PROMPT + ' Also explain.', 'Restore original keeps/restores original');
});

test('Manual mode shows comparison with Approve/Reject/Restore and records events on approval', async () => {
  const { chrome, doc, textarea } = bootContentScript({ mode: 'manual', storePrompts: false, promptText: LONG_PROMPT });
  const optimizeBtn = doc.getElementById('ats-optimize-btn');
  assert.ok(optimizeBtn, 'Optimize button injected in manual mode');

  (optimizeBtn.listeners.click || []).forEach((fn) => fn());
  const overlay = doc.getElementById('ats-compare-overlay');
  assert.ok(overlay, 'comparison overlay shown');
  assert.equal(textarea.value, LONG_PROMPT, 'input unchanged until Approve');

  overlay.clickWithAct('reject');
  assert.equal(textarea.value, LONG_PROMPT);
  assert.equal(doc.getElementById('ats-compare-overlay'), null);
  assert.equal((chrome._store['ats.events'] || []).length, 0);

  (doc.getElementById('ats-optimize-btn').listeners.click || []).forEach((fn) => fn());
  doc.getElementById('ats-compare-overlay').clickWithAct('approve');
  assert.notEqual(textarea.value, LONG_PROMPT, 'Approve applies optimized text');
  const events = chrome._store['ats.events'] || [];
  assert.equal(events.length, 1, 'Approve records one event');
  assert.equal(events[0].mode, 'manual');
  assert.equal(events[0].originalText, undefined);

  // Restore original after applying via new manual run
  textarea.value = LONG_PROMPT;
  (doc.getElementById('ats-optimize-btn').listeners.click || []).forEach((fn) => fn());
  doc.getElementById('ats-compare-overlay').clickWithAct('restore');
  assert.equal(textarea.value, LONG_PROMPT);
});

test('storePrompts=true opt-in stores prompt text on recorded events; messaging responds', async () => {
  const { chrome, doc, textarea, sendMessage } = bootContentScript({ mode: 'auto', storePrompts: true, promptText: LONG_PROMPT });
  const p = sendMessage({ type: 'getPlatform' });
  assert.ok(p);
  assert.equal(p.platform, 'chatgpt');
  const cp = sendMessage({ type: 'getCurrentPrompt' });
  assert.ok(cp);
  assert.equal(cp.prompt, LONG_PROMPT);

  textarea.dispatchEvent({ type: 'input' });
  await sleep(100);
  doc.getElementById('ats-suggestion-widget').clickWithAct('apply');
  const events = chrome._store['ats.events'] || [];
  assert.equal(events.length, 1);
  assert.equal(events[0].originalText, LONG_PROMPT, 'opt-in stores original prompt');
  assert.equal(typeof events[0].optimizedText, 'string');
});
