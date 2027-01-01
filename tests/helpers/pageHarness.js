'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { SRC, contentScriptFiles } = require('./loadExtension');
const { FakeDocument, createMutationObserverClass, mountHtmlIntoDocument } = require('./fakeDom');

const PLATFORM_SCENARIOS = [
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    url: 'https://chatgpt.com/',
    makeTextarea(doc) {
      const ta = doc.createElement('textarea');
      ta.setAttribute('placeholder', 'Message ChatGPT');
      return ta;
    },
    makeContentEditable(doc) {
      const el = doc.createElement('div');
      el.setAttribute('id', 'prompt-textarea');
      el.setAttribute('contenteditable', 'true');
      el.setAttribute('class', 'ProseMirror');
      el.setAttribute('role', 'textbox');
      return el;
    }
  },
  {
    id: 'claude',
    name: 'Claude',
    url: 'https://claude.ai/new',
    makeTextarea(doc) {
      const ta = doc.createElement('textarea');
      ta.setAttribute('placeholder', 'Write a message to Claude');
      return ta;
    },
    makeContentEditable(doc) {
      const el = doc.createElement('div');
      el.setAttribute('class', 'ProseMirror');
      el.setAttribute('contenteditable', 'true');
      el.setAttribute('role', 'textbox');
      el.setAttribute('data-placeholder', 'How can I help you today?');
      return el;
    }
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    url: 'https://gemini.google.com/app',
    makeTextarea(doc) {
      const ta = doc.createElement('textarea');
      ta.setAttribute('placeholder', 'Enter a prompt');
      return ta;
    },
    makeContentEditable(doc) {
      const el = doc.createElement('div');
      el.setAttribute('class', 'ql-editor');
      el.setAttribute('contenteditable', 'true');
      el.setAttribute('role', 'textbox');
      el.setAttribute('aria-label', 'Enter a prompt here');
      return el;
    }
  },
  {
    id: 'aistudio',
    name: 'Google AI Studio',
    url: 'https://aistudio.google.com/prompts/1',
    makeTextarea(doc) {
      const wrap = doc.createElement('ms-prompt-input-wrapper');
      const ta = doc.createElement('textarea');
      ta.setAttribute('aria-label', 'Prompt');
      ta.setAttribute('placeholder', 'Type something');
      wrap.appendChild(ta);
      doc.body.appendChild(wrap);
      return ta;
    },
    makeContentEditable(doc) {
      const el = doc.createElement('div');
      el.setAttribute('contenteditable', 'true');
      el.setAttribute('role', 'textbox');
      el.setAttribute('aria-label', 'Enter prompt');
      return el;
    }
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    url: 'https://chat.deepseek.com/',
    makeTextarea(doc) {
      const ta = doc.createElement('textarea');
      ta.setAttribute('id', 'chat-input');
      ta.setAttribute('placeholder', 'Message DeepSeek');
      return ta;
    },
    makeContentEditable(doc) {
      const el = doc.createElement('div');
      el.setAttribute('contenteditable', 'true');
      el.setAttribute('role', 'textbox');
      el.setAttribute('aria-label', 'Message DeepSeek');
      return el;
    }
  },
  {
    id: 'copilot',
    name: 'Microsoft Copilot',
    url: 'https://copilot.microsoft.com/',
    makeTextarea(doc) {
      const ta = doc.createElement('textarea');
      ta.setAttribute('id', 'userInput');
      ta.setAttribute('placeholder', 'Ask me anything');
      return ta;
    },
    makeContentEditable(doc) {
      const el = doc.createElement('div');
      el.setAttribute('contenteditable', 'true');
      el.setAttribute('role', 'textbox');
      el.setAttribute('aria-label', 'Ask Copilot');
      return el;
    }
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    url: 'https://www.perplexity.ai/',
    makeTextarea(doc) {
      const ta = doc.createElement('textarea');
      ta.setAttribute('id', 'ask-input');
      ta.setAttribute('placeholder', 'Ask anything');
      return ta;
    },
    makeContentEditable(doc) {
      const el = doc.createElement('div');
      el.setAttribute('contenteditable', 'true');
      el.setAttribute('role', 'textbox');
      el.setAttribute('data-placeholder', 'Ask anything');
      return el;
    }
  }
];

// Shared local storage backend that broadcasts proper Chrome storage.onChanged
// payloads (changesObj[key] = { oldValue, newValue }, areaName) to all contexts
// attached to this hub (simulating multiple tabs of one browser profile).
function createSharedStorageHub(initialStore) {
  const store = initialStore || {};
  const chromeInstances = [];
  const sentMessages = [];

  function fire(changes) {
    chromeInstances.slice().forEach((c) => {
      c.storage.onChanged._listeners.slice().forEach((fn) => fn(changes, 'local'));
    });
  }

  function makeChrome() {
    const onMessageListeners = [];
    const localListeners = [];
    const chrome = {
      storage: {
        local: {
          get(keys, cb) {
            const res = {};
            const list = Array.isArray(keys) ? keys : (keys && typeof keys === 'object' ? Object.keys(keys) : [keys]);
            if (keys === undefined || keys === null) {
              Object.keys(store).forEach((k) => { res[k] = store[k]; });
            } else {
              list.forEach((k) => {
                if (Object.prototype.hasOwnProperty.call(store, k)) res[k] = store[k];
                else if (keys && typeof keys === 'object' && !Array.isArray(keys)) res[k] = keys[k];
              });
            }
            cb(res);
          },
          set(items, cb) {
            const changes = {};
            Object.keys(items || {}).forEach((k) => {
              if (JSON.stringify(store[k]) === JSON.stringify(items[k])) return;
              changes[k] = { oldValue: store[k], newValue: items[k] };
              store[k] = items[k];
            });
            if (cb) cb();
            if (Object.keys(changes).length) fire(changes);
          },
          remove(keys, cb) {
            const arr = Array.isArray(keys) ? keys : [keys];
            const changes = {};
            arr.forEach((k) => {
              if (Object.prototype.hasOwnProperty.call(store, k)) {
                changes[k] = { oldValue: store[k], newValue: undefined };
                delete store[k];
              }
            });
            if (cb) cb();
            if (Object.keys(changes).length) fire(changes);
          },
          clear(cb) {
            const changes = {};
            Object.keys(store).forEach((k) => {
              changes[k] = { oldValue: store[k], newValue: undefined };
              delete store[k];
            });
            if (cb) cb();
            if (Object.keys(changes).length) fire(changes);
          }
        },
        onChanged: {
          _listeners: localListeners,
          addListener(fn) { if (!localListeners.includes(fn)) localListeners.push(fn); },
          removeListener(fn) {
            const i = localListeners.indexOf(fn);
            if (i >= 0) localListeners.splice(i, 1);
          }
        }
      },
      runtime: {
        lastError: null,
        onMessage: {
          addListener(fn) { if (!onMessageListeners.includes(fn)) onMessageListeners.push(fn); },
          removeListener(fn) {
            const i = onMessageListeners.indexOf(fn);
            if (i >= 0) onMessageListeners.splice(i, 1);
          },
          _listeners: onMessageListeners
        },
        sendMessage(msg, cb) {
          sentMessages.push(msg);
          if (typeof cb === 'function') cb({ ok: true });
        }
      },
      _store: store
    };
    chromeInstances.push(chrome);
    return chrome;
  }

  return {
    store,
    makeChrome,
    sentMessages,
    listenerCount: () => chromeInstances.reduce((n, c) => n + c.storage.onChanged._listeners.length, 0),
    chromeCount: () => chromeInstances.length
  };
}

function defaultSettings(overrides) {
  return Object.assign({
    mode: 'auto',
    autoDebounceMs: 30,
    autoSuggest: true,
    showComparison: true,
    storePrompts: false,
    compressLogs: false,
    theme: 'dark',
    enabled: true
  }, overrides || {});
}

function setText(el, text) {
  if (el.tagName === 'TEXTAREA') el.value = text;
  else el.textContent = text;
}

function getText(el) {
  if (!el) return '';
  if (el.tagName === 'TEXTAREA') return el.value;
  return el.innerText || el.textContent || '';
}

function bootContentPage(opts) {
  opts = opts || {};
  const hub = opts.hub || null;
  const chrome = hub ? hub.makeChrome() : (opts.chrome || require('./loadExtension').createChromeMock({
    'ats.settings': defaultSettings(opts.settings)
  }));
  if (typeof opts.runtimeSendMessage === 'function') {
    chrome.runtime.sendMessage = opts.runtimeSendMessage;
  }
  if (!hub && opts.initialStore) {
    Object.keys(chrome._store).forEach((k) => delete chrome._store[k]);
    Object.assign(chrome._store, opts.initialStore);
  }

  const doc = new FakeDocument();
  let editor = null;
  if (!opts.emptyPage) {
    const scenario = opts.scenario || PLATFORM_SCENARIOS[0];
    const kind = opts.kind || 'textarea';
    editor = kind === 'contenteditable' ? scenario.makeContentEditable(doc) : scenario.makeTextarea(doc);
    if (opts.skipAppend !== true && !doc.contains(editor)) doc.body.appendChild(editor);
    if (opts.promptText !== undefined) setText(editor, opts.promptText);
  }
  if (typeof opts.buildDom === 'function') opts.buildDom(doc);

  const urlObj = new URL(opts.url || 'https://chatgpt.com/');
  const location = {
    href: urlObj.href,
    origin: urlObj.origin,
    hostname: urlObj.hostname,
    pathname: urlObj.pathname,
    search: urlObj.search,
    hash: urlObj.hash
  };

  const winListeners = {};
  const clipboardWrites = [];

  function FakeEvent(type, init) {
    this.type = type;
    this.bubbles = true;
    this.cancelable = true;
    if (init) Object.assign(this, init);
  }

  const harness = {
    chrome,
    doc,
    editor,
    location,
    clipboardWrites,
    setText,
    getText,
    setLocation(nextUrl) {
      const u = new URL(nextUrl, location.origin);
      location.href = u.href;
      location.origin = u.origin;
      location.hostname = u.hostname;
      location.pathname = u.pathname;
      location.search = u.search;
      location.hash = u.hash;
    },
    fireWindowEvent(type) {
      (winListeners[type] || []).slice().forEach((fn) => fn({ type }));
    },
    winListenerCount(type) { return (winListeners[type] || []).length; },
    sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); },
    advanceTime(ms) { clockOffset += ms; },
    tabId: opts.tabId || 1,
    sendMessage(msg, sender, origin) {
      const listeners = chrome.runtime.onMessage._listeners
        ? chrome.runtime.onMessage._listeners
        : (chrome.runtime.onMessage.listeners || []);
      let response;
      for (const fn of listeners.slice()) {
        fn(msg, sender || { tab: { id: opts.tabId || 1 }, url: location.href, origin: origin || location.origin }, (r) => { response = r; });
      }
      return response;
    },
    flushMutations() { doc.flushMutations(); },
    clickAct(root, act) {
      const btn = root && root.querySelector(`[data-act="${act}"]`);
      if (!btn) throw new Error('Missing [data-act="' + act + '"] inside root');
      btn.click();
      return btn;
    },
    get settings() { return chrome._store['ats.settings']; },
    get events() { return chrome._store['ats.events'] || []; },
    get storageListenerCount() {
      return (chrome.storage.onChanged._listeners || chrome.storage.onChanged.listeners || []).length;
    },
    get messageListenerCount() {
      return (chrome.runtime.onMessage._listeners || chrome.runtime.onMessage.listeners || []).length;
    }
  };

  const history = {
    pushState(state, title, nextUrl) {
      if (nextUrl) harness.setLocation(nextUrl);
      return undefined;
    },
    replaceState(state, title, nextUrl) {
      if (nextUrl) harness.setLocation(nextUrl);
      return undefined;
    },
    _origPushState: null
  };

  let clockOffset = 0;
  function HarnessDate(...args) {
    if (!(this instanceof HarnessDate)) return Date.apply(null, args);
    if (args.length === 0) return new Date(Date.now() + clockOffset);
    return new Date(...args);
  }
  HarnessDate.now = () => Date.now() + clockOffset;
  HarnessDate.UTC = Date.UTC;
  HarnessDate.parse = Date.parse;
  HarnessDate.prototype = Date.prototype;

  const sandbox = {
    console,
    chrome,
    document: doc,
    location,
    history,
    navigator: {
      clipboard: {
        writeText(text) {
          clipboardWrites.push(String(text));
          return Promise.resolve();
        }
      }
    },
    URL,
    Date: HarnessDate,
    Math,
    JSON,
    Event: FakeEvent,
    InputEvent: FakeEvent,
    MutationObserver: createMutationObserverClass(doc),
    setTimeout,
    clearTimeout,
    Promise,
    getComputedStyle: (el) => doc.defaultView.getComputedStyle(el),
    addEventListener(type, fn, opts) {
      const arr = (winListeners[type] = winListeners[type] || []);
      arr.push(opts && opts.once ? function onceWrapper(ev) {
        const i = arr.indexOf(onceWrapper);
        if (i >= 0) arr.splice(i, 1);
        fn(ev);
      } : fn);
    },
    removeEventListener(type, fn) {
      winListeners[type] = (winListeners[type] || []).filter((f) => f !== fn);
    },
    dispatchEvent(ev) { (winListeners[ev.type] || []).slice().forEach((fn) => fn(ev)); }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  harness.sandbox = sandbox;
  harness.history = history;
  harness.unwrappedPushState = history.pushState;
  harness.unwrappedReplaceState = history.replaceState;

  const files = opts.files || contentScriptFiles();
  for (const rel of files) {
    const code = fs.readFileSync(path.join(SRC, rel), 'utf8');
    vm.runInContext(code, sandbox, { filename: rel });
  }

  return harness;
}

module.exports = {
  PLATFORM_SCENARIOS,
  createSharedStorageHub,
  defaultSettings,
  bootContentPage,
  setText,
  getText
};
