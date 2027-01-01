'use strict';
/**
 * Lightweight DOM test double for exercising adapters, content scripts and popup.
 * Supports compound CSS selectors used by the extension (tag, #id, .class,
 * [attr], [attr="v"], [attr*="v"], [attr^="v"], descendant combinators, commas),
 * bubbling events with working removeEventListener, MutationObserver records,
 * and contenteditable editing via createRange/execCommand('insertText').
 */

function splitOutside(str, sepChar) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '[' || ch === '(') depth++;
    if (ch === ']' || ch === ')') depth--;
    if (depth === 0 && ch === sepChar) {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function parseComplex(selector) {
  return splitOutside(selector.trim(), ' ');
}

function getAttr(el, name) {
  if (name === 'class') return el.className || '';
  if (name === 'id') return el.id || el.getAttribute('id');
  return el.getAttribute(name);
}

function matchesCompound(el, compound) {
  if (!el || !el.tagName) return false;
  let i = 0;
  if (compound[i] === '*') {
    i++;
  } else {
    const tagMatch = compound.slice(i).match(/^[a-zA-Z][a-zA-Z0-9-]*/);
    if (tagMatch) {
      if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
      i += tagMatch[0].length;
    }
  }
  while (i < compound.length) {
    const ch = compound[i];
    if (ch === '#') {
      const m = compound.slice(i + 1).match(/^[a-zA-Z0-9_-]+/);
      if (!m || (el.id || getAttr(el, 'id')) !== m[0]) return false;
      i += 1 + m[0].length;
    } else if (ch === '.') {
      const m = compound.slice(i + 1).match(/^[a-zA-Z0-9_-]+/);
      if (!m) return false;
      const classes = String(el.className || '').split(/\s+/).filter(Boolean);
      if (!classes.includes(m[0])) return false;
      i += 1 + m[0].length;
    } else if (ch === '[') {
      let depth = 0;
      let j = i;
      for (; j < compound.length; j++) {
        if (compound[j] === '[') depth++;
        if (compound[j] === ']') { depth--; if (depth === 0) break; }
      }
      const inner = compound.slice(i + 1, j).replace(/\s+[iI]$/, '');
      const opMatch = inner.match(/^([^=*^$~]+?)\s*(\*=|\^=|\$=|=)\s*(?:"([^"]*)"|'([^']*)'|(.*))$/);
      if (opMatch) {
        const attrName = opMatch[1].trim();
        const op = opMatch[2];
        const val = opMatch[3] !== undefined ? opMatch[3] : (opMatch[4] !== undefined ? opMatch[4] : opMatch[5]);
        const actual = el.getAttribute(attrName);
        if (actual === null || actual === undefined) return false;
        const s = String(actual);
        if (op === '=' && s !== val) return false;
        if (op === '*=' && !s.includes(val)) return false;
        if (op === '^=' && !s.startsWith(val)) return false;
        if (op === '$=' && !s.endsWith(val)) return false;
      } else {
        const attrName = inner.trim();
        if (el.getAttribute(attrName) === null || el.getAttribute(attrName) === undefined) return false;
      }
      i = j + 1;
    } else if (ch === ':') {
      const m = compound.slice(i).match(/^:([a-z-]+)/);
      if (!m) return false;
      if (m[1] === 'checked' && !el.checked) return false;
      i += m[0].length;
    } else {
      i++;
    }
  }
  return true;
}

function matchesComplex(el, parts) {
  let idx = parts.length - 1;
  if (!matchesCompound(el, parts[idx])) return false;
  idx--;
  let cur = el.parentNode;
  while (idx >= 0 && cur) {
    if (cur.tagName && matchesCompound(cur, parts[idx])) idx--;
    cur = cur.parentNode;
  }
  return idx < 0;
}

function matchesSelector(el, selector) {
  if (!el || !selector) return false;
  const groups = splitOutside(String(selector), ',');
  return groups.some((g) => matchesComplex(el, parseComplex(g)));
}

function descendants(root, out = []) {
  for (const c of root.children || []) {
    if (c.tagName) {
      out.push(c);
      descendants(c, out);
    }
  }
  return out;
}

let NEXT_UID = 1;

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.uid = NEXT_UID++;
    this.tagName = String(tagName || 'div').toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = ownerDocument || null;
    this.children = [];
    this.parentNode = null;
    this.listeners = {};
    this.attributes = {};
    this._value = '';
    this._text = '';
    this._innerHTML = '';
    this._ce = undefined;
    this._connected = false;
    this._hidden = false;
    this.className = '';
    this.id = '';
    this.disabled = false;
    this.readOnly = false;
    this.checked = false;
    this.type = '';
    this.hidden = false;
    this.offsetParent = {};
    this.style = {};
    const self = this;
    this.classList = {
      _list() { return String(self.className || '').split(/\s+/).filter(Boolean); },
      _write(arr) { self.className = arr.join(' '); self.attributes.class = self.className; },
      add(...cls) { const a = this._list(); for (const c of cls) if (!a.includes(c)) a.push(c); this._write(a); },
      remove(...cls) { this._write(this._list().filter((c) => !cls.includes(c))); },
      contains(c) { return this._list().includes(c); },
      toggle(c, force) {
        const a = this._list();
        const has = a.includes(c);
        const want = force === undefined ? !has : !!force;
        if (want && !has) a.push(c);
        if (!want && has) a.splice(a.indexOf(c), 1);
        this._write(a);
        return want;
      }
    };
  }

  get isConnected() { return !!this._connected; }

  get value() { return this._value; }
  set value(v) { this._value = v == null ? '' : String(v); }

  _fullText() {
    let out = this._text || '';
    for (const c of this.children) if (c && c.tagName) out += c._fullText();
    return out;
  }

  get textContent() { return this._fullText(); }
  set textContent(v) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = v == null ? '' : String(v);
  }

  get innerText() { return this._fullText(); }
  set innerText(v) {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = v == null ? '' : String(v);
  }

  get isContentEditable() {
    if (this.tagName === 'INPUT' || this.tagName === 'TEXTAREA') return false;
    if (this._ce !== undefined) return this._ce;
    const ce = this.getAttribute('contenteditable');
    return ce === 'true' || ce === '' || ce === 'plaintext-only';
  }
  set isContentEditable(v) { this._ce = !!v; }

  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    this._innerHTML = String(v);
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this._text = '';
    parseFragmentInto(this, this._innerHTML);
  }

  _setConnected(state) {
    this._connected = !!state;
    for (const c of this.children) c._setConnected(state);
  }

  setAttribute(k, v) {
    const val = String(v);
    this.attributes[k] = val;
    if (k === 'id') this.id = val;
    else if (k === 'class') this.className = val;
    else if (k === 'readonly') this.readOnly = true;
    else if (k === 'disabled') this.disabled = true;
    else if (k === 'type') this.type = val;
    else if (k === 'value') this.value = val;
    else if (k === 'contenteditable') this._ce = undefined;
  }

  getAttribute(k) {
    return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
  }

  removeAttribute(k) {
    delete this.attributes[k];
    if (k === 'id') this.id = '';
    else if (k === 'class') this.className = '';
    else if (k === 'readonly') this.readOnly = false;
    else if (k === 'disabled') this.disabled = false;
    else if (k === 'contenteditable') this._ce = undefined;
  }

  hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); }

  appendChild(child) {
    if (!child) return child;
    if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.children.push(child);
    const doc = this.ownerDocument;
    const connected = this._connected || this === (doc && doc.documentElement) || this === (doc && doc.body);
    child._setConnected(connected);
    if (doc && doc._queueMutation) {
      doc._queueMutation({ type: 'childList', target: this, addedNodes: [child], removedNodes: [] });
    }
    return child;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    child._setConnected(false);
    const doc = this.ownerDocument;
    if (doc && doc._queueMutation) {
      doc._queueMutation({ type: 'childList', target: this, addedNodes: [], removedNodes: [child] });
    }
    return child;
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  addEventListener(type, fn, opts) {
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push({ fn, capture: opts === true || !!(opts && opts.capture) });
  }

  removeEventListener(type, fn, opts) {
    if (!this.listeners[type]) return;
    const cap = opts === true || !!(opts && opts.capture);
    const hasOpts = opts !== undefined;
    this.listeners[type] = this.listeners[type].filter((e) => {
      if (e.fn !== fn) return true;
      return hasOpts ? e.capture !== cap : false;
    });
  }

  listenerCount(type) { return (this.listeners[type] || []).length; }

  dispatchEvent(ev) {
    if (typeof ev === 'string') ev = { type: ev };
    if (!ev || !ev.type) throw new Error('dispatchEvent requires event type');
    ev.target = ev.target || this;
    if (ev.bubbles === undefined) ev.bubbles = true;
    ev.currentTarget = this;
    if (!ev.preventDefault) ev.preventDefault = () => { ev.defaultPrevented = true; };
    if (!ev.stopPropagation) ev.stopPropagation = () => { ev._stopped = true; };
    const list = (this.listeners[ev.type] || []).slice();
    for (const entry of list) entry.fn.call(this, ev);
    if (ev.bubbles && !ev._stopped && this.parentNode) {
      this.parentNode.dispatchEvent(ev);
    }
    return !ev.defaultPrevented;
  }

  click() {
    const type = (this.getAttribute('type') || this.type || '').toLowerCase();
    if (this.tagName === 'INPUT' && (type === 'checkbox' || type === 'radio')) {
      const before = this.checked;
      const ev = { type: 'click', bubbles: true, cancelable: true };
      this.dispatchEvent(ev);
      if (ev.defaultPrevented) return;
      if (type === 'checkbox') this.checked = !before;
      else {
        const doc = this.ownerDocument;
        if (doc) {
          const name = this.getAttribute('name');
          for (const other of doc.querySelectorAll('input[type="radio"]')) {
            if ((other.getAttribute('name') || '') === (name || '')) other.checked = false;
          }
        }
        this.checked = true;
      }
      this.dispatchEvent({ type: 'change', bubbles: true });
      return;
    }
    this.dispatchEvent({ type: 'click', bubbles: true, cancelable: true });
  }

  closest(sel) {
    let cur = this;
    while (cur && cur.tagName) {
      if (matchesSelector(cur, sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  matches(sel) { return matchesSelector(this, sel); }

  querySelectorAll(sel) {
    return descendants(this).filter((el) => matchesSelector(el, sel));
  }

  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }

  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }

  getClientRects() { return this._hidden ? [] : [{}]; }
  getBoundingClientRect() {
    return this._hidden ? { width: 0, height: 0, top: 0, left: 0 } : { width: 400, height: 80, top: 0, left: 0 };
  }
}

class FakeDocument {
  constructor() {
    this.readyState = 'complete';
    this._observers = [];
    this._pendingMutations = [];
    this._mutationScheduled = false;
    this._listeners = {};
    this._selEl = null;

    this.documentElement = new FakeElement('html', this);
    this.documentElement._setConnected(true);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);

    const self = this;
    const selection = {
      ranges: [],
      removeAllRanges() { this.ranges = []; },
      addRange(r) { this.ranges.push(r); }
    };
    this.defaultView = {
      getComputedStyle(el) {
        return { display: el._hidden ? 'none' : 'block', visibility: 'visible' };
      },
      getSelection() { return selection; }
    };
    this._selection = selection;
  }

  _queueMutation(rec) {
    this._pendingMutations.push(rec);
    if (!this._mutationScheduled && typeof setTimeout === 'function') {
      this._mutationScheduled = true;
      setTimeout(() => this.flushMutations(), 0);
    }
  }

  flushMutations() {
    this._mutationScheduled = false;
    if (!this._pendingMutations.length) return 0;
    const batch = this._pendingMutations.splice(0);
    for (const ob of this._observers.slice()) {
      if (!ob._disconnected && ob._active) {
        try { ob._callback(batch); } catch (e) { /* ignore observer errors */ }
      }
    }
    return batch.length;
  }

  activeObserverCount() {
    return this._observers.filter((o) => !o._disconnected && o._active).length;
  }

  createElement(tag) { return new FakeElement(tag, this); }

  createTextNode(text) { return { nodeType: 3, textContent: String(text), nodeValue: String(text) }; }

  createRange() {
    const doc = this;
    return {
      _el: null,
      selectNodeContents(el) { this._el = el; doc._selEl = el; },
      deleteContents() { if (this._el) this._el.textContent = ''; },
      insertNode(node) {
        if (this._el) this._el.textContent = (this._el.textContent || '') + (node.textContent || '');
      },
      setStartAfter() {},
      collapse() {}
    };
  }

  execCommand(cmd, ui, text) {
    if (cmd !== 'insertText' || !this._selEl) return false;
    this._selEl.textContent = String(text == null ? '' : text);
    return true;
  }

  getSelection() { return this._selection; }

  addEventListener(type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); }
  removeEventListener(type, fn) {
    this._listeners[type] = (this._listeners[type] || []).filter((f) => f !== fn);
  }
  dispatchEvent(ev) {
    (this._listeners[ev.type] || []).slice().forEach((fn) => fn(ev));
    return true;
  }

  querySelectorAll(sel) { return descendants(this.documentElement).filter((el) => matchesSelector(el, sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }

  getElementById(id) {
    const all = descendants(this.documentElement);
    for (const el of all) {
      if (el.id === id || el.getAttribute('id') === id) return el;
    }
    return null;
  }

  contains(el) { return this.documentElement.contains(el); }

  _registerObserver(ob) {
    this._observers.push(ob);
  }
}

function createMutationObserverClass(doc) {
  return function MutationObserver(callback) {
    this._callback = callback;
    this._disconnected = false;
    this._active = false;
    this._target = null;
    this._options = null;
    doc._registerObserver(this);
    this.observe = (target, options) => {
      this._target = target;
      this._options = options;
      this._active = true;
      this._disconnected = false;
    };
    this.disconnect = () => {
      this._disconnected = true;
      this._active = false;
    };
    this.takeRecords = () => [];
  };
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function applyAttrString(el, rawAttrs) {
  const re = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(rawAttrs)) !== null) {
    const k = m[1];
    if (k === '/') continue;
    const v = m[2] !== undefined ? m[2] : (m[3] !== undefined ? m[3] : (m[4] !== undefined ? m[4] : ''));
    el.setAttribute(k, v);
    if (k === 'readonly') el.readOnly = true;
    if (k === 'disabled') el.disabled = true;
    if (k === 'checked') el.checked = true;
    if (k === 'value') el.value = v;
  }
}

function parseFragmentInto(parent, html) {
  const doc = parent.ownerDocument || parent;
  const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:[^>"']|"[^"]*"|'[^']*')*?)>/g;
  const stack = [parent];
  let lastIndex = 0;
  let m;
  while ((m = tokenRe.exec(html)) !== null) {
    const textChunk = html.slice(lastIndex, m.index);
    if (textChunk.trim()) {
      const top = stack[stack.length - 1];
      top._text = (top._text || '') + textChunk;
    }
    lastIndex = tokenRe.lastIndex;
    if (m[1]) {
      const closeTag = m[1].toLowerCase();
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s].tagName.toLowerCase() === closeTag) {
          stack.length = s;
          break;
        }
      }
    } else if (m[2]) {
      const tagName = m[2];
      const el = new FakeElement(tagName, doc);
      applyAttrString(el, m[3] || '');
      stack[stack.length - 1].appendChild(el);
      const selfClosing = /\/\s*$/.test(m[3] || '') || VOID_TAGS.has(tagName.toLowerCase());
      if (!selfClosing) stack.push(el);
    }
  }
  const tail = html.slice(lastIndex);
  if (tail.trim()) {
    const top = stack[stack.length - 1];
    top._text = (top._text || '') + tail;
  }
  return parent;
}

// Parse an HTML document's <body> into FakeElements, excluding <script> and <style> blocks.
function mountHtmlIntoDocument(doc, html) {
  const bodyMatch = String(html).match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  let inner = bodyMatch ? bodyMatch[1] : String(html);
  inner = inner
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '');
  parseFragmentInto(doc.body, inner);
  doc.body._setConnected(true);
  return doc;
}

module.exports = {
  FakeElement,
  FakeDocument,
  createMutationObserverClass,
  matchesSelector,
  mountHtmlIntoDocument
};
