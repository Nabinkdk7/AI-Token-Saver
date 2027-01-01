/**
 * websiteAdapters.js
 * Shared adapter engine: registry, boundary-safe host matching, scored and
 * selector-agnostic prompt editor detection (textarea + contenteditable only,
 * never <input> fields), native-compatible text extraction/insertion,
 * per-adapter MutationObserver monitoring, compatibility checks and cleanup.
 *
 * Classic script - no modules. Attaches AI.WebsiteAdapters.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});
  var registry = AI.WebsiteAdapters && AI.WebsiteAdapters.adapters ? AI.WebsiteAdapters : { adapters: {} };
  var WA = registry;
  AI.WebsiteAdapters = WA;

  function docRoot(root) {
    if (root) return root;
    return typeof document !== 'undefined' ? document : null;
  }

  function attr(el, name) {
    try {
      if (el && typeof el.getAttribute === 'function') return el.getAttribute(name) || '';
    } catch (e) { /* ignore */ }
    return '';
  }

  function stripHost(value) {
    if (AI.Platforms && typeof AI.Platforms.stripHost === 'function') {
      return AI.Platforms.stripHost(value);
    }
    if (typeof value !== 'string') return '';
    var s = value.trim().toLowerCase();
    if (!s) return '';
    if (s.indexOf('://') !== -1) {
      try { return new URL(s).hostname.toLowerCase().replace(/\.$/, ''); }
      catch (e) { s = s.split('://')[1] || ''; }
    }
    s = s.split('/')[0].split('?')[0].split('#')[0];
    return s.replace(/\.$/, '');
  }

  function hostMatches(hostOrUrl, suffix) {
    var h = stripHost(hostOrUrl);
    var s = stripHost(suffix);
    if (!h || !s) return false;
    if (h === s || h === s + '.') return true;
    return h.length > s.length + 1 && h.slice(-(s.length + 1)) === '.' + s;
  }

  function hostOf(url) {
    return stripHost(url);
  }

  function isVisible(el) {
    if (!el) return false;
    try {
      if (el.isConnected === false) return false;
      var hiddenAttr = attr(el, 'aria-hidden');
      if (hiddenAttr === 'true') return false;
      if (el.offsetParent === null) {
        var rects = typeof el.getClientRects === 'function' ? el.getClientRects() : null;
        // position:fixed elements can have offsetParent === null while visible.
        if (!rects || rects.length === 0) return false;
      }
      if (el.ownerDocument && el.ownerDocument.defaultView &&
          typeof el.ownerDocument.defaultView.getComputedStyle === 'function') {
        var cs = el.ownerDocument.defaultView.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden')) return false;
      }
    } catch (e) { /* ignore visibility check errors */ }
    return true;
  }

  function rawAttr(el, name) {
    try {
      if (el && typeof el.getAttribute === 'function') return el.getAttribute(name);
    } catch (e) { /* ignore */ }
    return null;
  }

  function isContentEditable(el) {
    if (!el) return false;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return false;
    if (el.isContentEditable === true) return true;
    var ce = rawAttr(el, 'contenteditable');
    if (ce === null || ce === undefined) return false;
    ce = String(ce).toLowerCase();
    return ce === 'true' || ce === '' || ce === 'plaintext-only';
  }

  function isEditableTarget(el) {
    if (!el) return false;
    var tag = String(el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return true;
    return isContentEditable(el);
  }

  function hasReadonly(el) {
    if (!el) return false;
    if (el.readOnly === true) return true;
    var ro = rawAttr(el, 'readonly');
    if (ro === null || ro === undefined) return false;
    ro = String(ro).toLowerCase();
    return ro === '' || ro === 'true' || ro === 'readonly';
  }

  // Only textarea and contenteditable are eligible. Reject login, search-only,
  // and non-prompt form controls so unrelated forms are never modified.
  function isSafeCandidate(el, spec, primaryMatch) {
    spec = spec || {};
    if (!isEditableTarget(el)) return false;
    if (el.disabled || hasReadonly(el)) return false;
    if (!isVisible(el)) return false;
    var type = attr(el, 'type').toLowerCase();
    if (type === 'hidden' || type === 'password' || type === 'email' ||
        type === 'tel' || type === 'url' || type === 'number' || type === 'search') return false;
    var lbl = labelText(el);
    if (/^\s*search\b/i.test(lbl)) return false;
    try {
      if (typeof el.closest === 'function') {
        if (el.closest('[role="search"]')) return false;
        var loginForm = el.closest('form');
        if (loginForm && typeof loginForm.querySelector === 'function' &&
            loginForm.querySelector('input[type="password"]')) return false;
        if (el.closest('form[action*="login" i], form[action*="signin" i], form[id*="login" i], form[class*="login" i]')) return false;
      }
    } catch (e) { /* ignore selector errors in minimal DOM implementations */ }
    return true;
  }

  function labelText(el) {
    return [
      attr(el, 'placeholder'),
      attr(el, 'data-placeholder'),
      attr(el, 'aria-label'),
      attr(el, 'title')
    ].join(' ').replace(/\s+/g, ' ').trim();
  }

  function classText(el) {
    var c = el.className;
    if (typeof c === 'string') return c + ' ' + attr(el, 'id');
    return String(c && c.baseVal ? c.baseVal : '') + ' ' + attr(el, 'id');
  }

  function scoreCandidate(el, spec, primaryIndex) {
    spec = spec || {};
    var primaryMatch = primaryIndex >= 0;
    if (!isSafeCandidate(el, spec, primaryMatch)) return -10000;

    var label = labelText(el);
    var cls = classText(el);
    var tag = String(el.tagName || '').toUpperCase();
    var score = 0;

    if (primaryMatch) score += Math.max(40, 120 - primaryIndex * 4);

    var positiveRe = spec.positiveLabels || /\b(message|prompt|ask anything|ask a question|ask a follow[- ]?up|ask|type a message|type your|write a message|enter a prompt|how can i help|reply to|tell me|compose)\b/i;
    if (positiveRe.test(label)) score += 55;

    var negativeRe = spec.negativeLabels || /\b(search|filter|rename|chat title|username|password|email|web address|phone number|verification code)\b/i;
    if (negativeRe.test(label) && !(spec.positiveLabels && positiveRe.test(label) && primaryMatch)) {
      score -= 120;
    }
    // Explicitly penalize placeholders that begin with "Search ".
    if (/^\s*search\b/i.test(label) && !primaryMatch) score -= 120;

    if (attr(el, 'role') === 'textbox') score += 25;
    if (attr(el, 'aria-multiline') === 'true') score += 10;
    if (/composer|prompt[-_ ]?input|chat[-_ ]?input|userinput|ql-editor|prosemirror|text-input/i.test(cls) ||
        /(?:^|[\s_-])editor(?:$|[\s_-])/.test(cls)) score += 30;
    if (tag === 'TEXTAREA') {
      score += 15;
      if (!label && spec.allowUnlabeledTextarea !== false && spec.generic !== true) score += 25;
    }
    if (isContentEditable(el)) {
      score += 15;
      if (!label && spec.allowUnlabeledContenteditable !== false && spec.generic !== true) score += 25;
    }

    // Geometry sanity: tiny single-line boxes are less likely to be main composers.
    try {
      if (typeof el.getBoundingClientRect === 'function') {
        var r = el.getBoundingClientRect();
        if (r && r.width > 0 && r.width < 100) score -= 40;
      }
    } catch (e) { /* ignore */ }

    return score;
  }

  function queryAll(root, selector) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    try {
      var list = root.querySelectorAll(selector);
      var out = [];
      if (!list) return out;
      for (var i = 0; i < list.length; i++) out.push(list[i]);
      return out;
    } catch (e) {
      return [];
    }
  }

  function pushUnique(arr, el) {
    if (arr.indexOf(el) === -1) arr.push(el);
  }

  function findScoredInput(root, spec) {
    root = docRoot(root);
    spec = spec || {};
    if (!root) return { element: null, confidence: 'none', score: 0, method: 'none', selectorMatched: false };

    var primaryEls = [];
    var selectors = spec.selectors || [];
    var selectorResults = [];
    for (var s = 0; s < selectors.length; s++) {
      var found = queryAll(root, selectors[s]);
      selectorResults.push(found);
      for (var f = 0; f < found.length; f++) pushUnique(primaryEls, found[f]);
    }

    function selIndexOf(el) {
      for (var q = 0; q < selectorResults.length; q++) {
        if (selectorResults[q].indexOf(el) !== -1) return q;
      }
      return -1;
    }

    var candidates = [];
    primaryEls.forEach(function (el) { pushUnique(candidates, el); });
    queryAll(root, 'textarea').forEach(function (el) { pushUnique(candidates, el); });
    queryAll(root, '[contenteditable]').forEach(function (el) { pushUnique(candidates, el); });

    var best = null;
    var bestScore = -10000;
    var bestSelIdx = -1;
    for (var i = 0; i < candidates.length; i++) {
      var el = candidates[i];
      var sc = scoreCandidate(el, spec, selIndexOf(el));
      if (sc > bestScore) {
        bestScore = sc;
        best = el;
        bestSelIdx = selIndexOf(el);
      }
    }

    var minScore = typeof spec.minScore === 'number' ? spec.minScore : 40;
    if (!best || bestScore < minScore) {
      return { element: null, confidence: 'none', score: bestScore, method: 'none', selectorMatched: false };
    }

    var isPrimary = bestSelIdx !== -1;
    var confidence = 'medium';
    if ((isPrimary && bestScore >= 70) || bestScore >= 95) confidence = 'high';
    else if (bestScore < 65) confidence = 'low';

    return {
      element: best,
      confidence: confidence,
      score: bestScore,
      method: isPrimary ? 'selector+heuristics' : 'heuristics',
      selectorMatched: isPrimary
    };
  }

  function findInput(root) {
    var res = findScoredInput(root, {
      selectors: [],
      minScore: 20,
      allowUnlabeledTextarea: true,
      allowUnlabeledContenteditable: true,
      positiveLabels: /\b(message|prompt|ask|write|tell|input|type|compose|text|question)\b/i
    });
    return res.element;
  }

  function getEditorText(input) {
    if (!input) return '';
    try {
      var tag = String(input.tagName || '').toUpperCase();
      if (tag === 'TEXTAREA' || tag === 'INPUT') {
        return typeof input.value === 'string' ? input.value : '';
      }
      var txt = (typeof input.innerText === 'string' && input.innerText.length > 0) ? input.innerText : input.textContent;
      if (typeof txt !== 'string' && typeof input.value === 'string') txt = input.value;
      txt = typeof txt === 'string' ? txt : '';
      return txt.replace(/\u00a0/g, ' ').replace(/\r\n/g, '\n');
    } catch (e) {
      return '';
    }
  }

  function normCompare(s) {
    return String(s || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function makeEvent(type, init) {
    try {
      if (type === 'input' && typeof global.InputEvent === 'function') {
        return new global.InputEvent('input', init || { bubbles: true, cancelable: true });
      }
      if (typeof global.Event === 'function') return new global.Event(type, init || { bubbles: true });
    } catch (e) { /* fall through */ }
    return { type: type, bubbles: true };
  }

  function dispatchStandardEvents(input, text) {
    try {
      input.dispatchEvent(makeEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: text }));
    } catch (e) {
      try { input.dispatchEvent({ type: 'input', bubbles: true }); } catch (e2) { /* ignore */ }
    }
  }

  function setNativeValue(el, text) {
    var proto = Object.getPrototypeOf(el);
    var depth = 0;
    while (proto && depth < 6) {
      var desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && typeof desc.set === 'function') {
        // Avoid plain-object prototype setters in mock environments only if native setter fails.
        try { desc.set.call(el, text); return; } catch (e) { break; }
      }
      proto = Object.getPrototypeOf(proto);
      depth++;
    }
    el.value = text;
  }

  // Inserts text in a way that native frameworks (React controlled textareas,
  // ProseMirror/Lexical/Quill contenteditable editors) can observe, without
  // relying solely on innerHTML replacement.
  function setEditorText(input, text) {
    if (!isEditableTarget(input)) return { ok: false, method: 'unsupported-element', verified: false };
    text = String(text == null ? '' : text);
    try { if (typeof input.focus === 'function') input.focus(); } catch (e) { /* ignore */ }

    var tag = String(input.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') {
      try {
        setNativeValue(input, text);
        dispatchStandardEvents(input, text);
        try { input.dispatchEvent(makeEvent('change', { bubbles: true })); } catch (e2) { /* ignore */ }
        var okTa = normCompare(getEditorText(input)) === normCompare(text);
        return { ok: okTa, method: 'native-value', verified: okTa };
      } catch (e) {
        return { ok: false, method: 'native-value-error', verified: false };
      }
    }

    // contenteditable path
    var doc = input.ownerDocument || (typeof document !== 'undefined' ? document : null);
    var win = (doc && doc.defaultView) || (typeof window !== 'undefined' ? window : global);
    var method = 'none';
    var execAttempted = false;

    if (doc && typeof doc.createRange === 'function') {
      try {
        var sel = (win && typeof win.getSelection === 'function') ? win.getSelection()
          : (typeof doc.getSelection === 'function' ? doc.getSelection() : null);
        if (sel) {
          var range = doc.createRange();
          range.selectNodeContents(input);
          sel.removeAllRanges();
          sel.addRange(range);

          if (typeof doc.execCommand === 'function') {
            execAttempted = true;
            try { doc.execCommand('insertText', false, text); } catch (eExec) { /* ignore */ }
            method = 'execCommand';
          }

          var afterExec = getEditorText(input);
          // Only fall back if execCommand was unavailable or clearly did not apply.
          if (!execAttempted || normCompare(afterExec) !== normCompare(text)) {
            var range2 = doc.createRange();
            range2.selectNodeContents(input);
            range2.deleteContents();
            var node = doc.createTextNode(text);
            range2.insertNode(node);
            range2.setStartAfter(node);
            range2.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range2);
            method = execAttempted ? 'execCommand+range' : 'range';
          }
          dispatchStandardEvents(input, text);
        }
      } catch (eRange) { /* fall through to innerText fallback */ }
    }

    if (normCompare(getEditorText(input)) !== normCompare(text)) {
      try {
        input.innerText = text;
        if (normCompare(getEditorText(input)) !== normCompare(text)) input.textContent = text;
        method = method === 'none' ? 'innerText' : method + '+innerText';
        dispatchStandardEvents(input, text);
      } catch (eInner) {
        return { ok: false, method: 'error', verified: false };
      }
    }

    var verified = normCompare(getEditorText(input)) === normCompare(text);
    return { ok: verified, method: method || 'fallback', verified: verified };
  }

  function copyToClipboard(text) {
    return new Promise(function (resolve) {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard &&
            typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(String(text)).then(function () { resolve(true); }, function () { resolve(false); });
          return;
        }
      } catch (e) { /* ignore */ }
      resolve(false);
    });
  }

  function createDomMonitor(adapter, callback, root) {
    var stopped = false;
    var timer = null;
    var observer = null;
    var lastHref = '';
    try { lastHref = (typeof location !== 'undefined' && location.href) || ''; } catch (e) { lastHref = ''; }

    function runCallback(reason) {
      if (stopped) return;
      try { callback({ reason: reason || 'mutation' }); } catch (e) { /* never break host page */ }
    }

    function schedule(reason) {
      if (stopped || timer) return;
      timer = setTimeout(function () {
        timer = null;
        runCallback(reason);
      }, adapter.observeDebounceMs || 150);
    }

    var target = (root && root.body) ? root.body : root;
    if (!target && typeof document !== 'undefined') target = document.body || document.documentElement;

    if (typeof MutationObserver !== 'undefined' && target) {
      try {
        observer = new MutationObserver(function (mutations) {
          var href = '';
          try { href = (typeof location !== 'undefined' && location.href) || ''; } catch (e) { href = ''; }
          if (href !== lastHref) {
            lastHref = href;
            schedule('navigation');
            return;
          }
          // Ignore mutations that come only from our own floating UI so our
          // widgets never re-trigger scans or loops.
          var onlyOwnUi = true;
          for (var i = 0; i < mutations.length; i++) {
            var m = mutations[i];
            var t = m && m.target;
            var id = t && t.id ? String(t.id) : '';
            if (id.indexOf('ats-') === 0) continue;
            var added = (m && m.addedNodes) || [];
            var removed = (m && m.removedNodes) || [];
            var nodes = added.length ? added : removed;
            var allOwn = nodes.length > 0;
            for (var n = 0; n < nodes.length; n++) {
              var nid = nodes[n] && nodes[n].id ? String(nodes[n].id) : '';
              if (nid.indexOf('ats-') !== 0) { allOwn = false; break; }
            }
            if (!allOwn) { onlyOwnUi = false; break; }
          }
          if (!onlyOwnUi) schedule('mutation');
        });
        try {
          observer.observe(target, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['contenteditable', 'placeholder', 'aria-label', 'role']
          });
        } catch (eObserve) {
          observer.observe(target, { childList: true, subtree: true });
        }
      } catch (eMO) {
        observer = null;
      }
    }

    // Also catch SPA history navigation (pushState does not fire popstate).
    function onPop() { schedule('navigation'); }
    try {
      if (typeof global.addEventListener === 'function') {
        global.addEventListener('popstate', onPop);
        global.addEventListener('hashchange', onPop);
      }
    } catch (eWin) { /* ignore */ }

    return {
      stop: function () {
        if (stopped) return;
        stopped = true;
        if (timer) { clearTimeout(timer); timer = null; }
        if (observer) {
          try {
            if (typeof observer.disconnect === 'function') observer.disconnect();
          } catch (eD) { /* ignore */ }
          observer = null;
        }
        try {
          if (typeof global.removeEventListener === 'function') {
            global.removeEventListener('popstate', onPop);
            global.removeEventListener('hashchange', onPop);
          }
        } catch (eR) { /* ignore */ }
      },
      isStopped: function () { return stopped; },
      trigger: runCallback
    };
  }

  function createAdapter(spec) {
    spec = spec || {};
    var hosts = (spec.hosts || []).slice();
    var selectors = (spec.selectors || []).slice();
    var activeMonitor = null;

    var adapter = {
      id: spec.id,
      name: spec.name || spec.id,
      hosts: hosts,
      selectors: selectors,
      integrationType: 'dedicated',
      observeDebounceMs: spec.observeDebounceMs || 150,

      // 1. Website detection (accepts bare hostname or full URL)
      matches: function (hostOrUrl) {
        if (!hostOrUrl) return false;
        for (var i = 0; i < hosts.length; i++) {
          if (hostMatches(hostOrUrl, hosts[i])) return true;
        }
        return false;
      },

      // 2. Input editor detection (textarea + contenteditable)
      findInput: function (root) {
        return findScoredInput(root, spec).element || null;
      },

      findInputInfo: function (root) {
        return findScoredInput(root, spec);
      },

      // 3. Prompt extraction
      getPrompt: function (input) {
        return getEditorText(input);
      },
      extractPrompt: function (input) {
        return getEditorText(input);
      },

      // 4. Prompt insertion (user-approved writes only)
      setPrompt: function (input, text) {
        if (!input || elDisabled(input)) return { ok: false, method: 'disabled-or-missing', verified: false };
        return setEditorText(input, text);
      },
      insertPrompt: function (input, text) {
        return adapter.setPrompt(input, text);
      },

      // 5. Dynamic UI monitoring via MutationObserver (returns stoppable handle)
      observe: function (callback, root) {
        if (activeMonitor) { activeMonitor.stop(); activeMonitor = null; }
        activeMonitor = createDomMonitor(adapter, callback || function () {}, root);
        return activeMonitor;
      },

      // 6. Platform-specific compatibility checks
      compatibility: function (root) {
        var info = adapter.findInputInfo(root);
        var el = info.element;
        var type = el ? (String(el.tagName).toUpperCase() === 'TEXTAREA' ? 'textarea' : 'contenteditable') : 'none';
        return {
          platform: adapter.id,
          platformName: adapter.name,
          adapterLoaded: true,
          integrated: true,
          integrationType: 'dedicated',
          editorFound: !!el,
          inputFound: !!el,
          editorType: type,
          canInsert: !!el && !el.disabled && !el.readOnly,
          confidence: el ? info.confidence : 'none',
          detectionMethod: info.method,
          status: el ? 'ready' : 'editor-not-found',
          notes: spec.notes || 'Dedicated adapter with heuristic editor fallback.'
        };
      },
      checkCompatibility: function (root) {
        return adapter.compatibility(root);
      },

      getPlatformLabel: function () {
        return adapter.name;
      },

      // 8. Safe cleanup (idempotent)
      cleanup: function () {
        if (activeMonitor) { activeMonitor.stop(); activeMonitor = null; }
        if (typeof spec.onCleanup === 'function') {
          try { spec.onCleanup(); } catch (e) { /* ignore */ }
        }
      }
    };

    return adapter;
  }

  function elDisabled(el) {
    return !!(el.disabled || hasReadonly(el));
  }

  function register(adapter) {
    if (!adapter || !adapter.id) throw new Error('Adapter requires an id');
    WA.adapters[adapter.id] = adapter;
    return adapter;
  }

  function detect(url) {
    if (typeof url !== 'string' || url.length === 0) return null;
    var host = hostOf(url);
    if (!host) return null;
    for (var id in WA.adapters) {
      if (Object.prototype.hasOwnProperty.call(WA.adapters, id)) {
        var a = WA.adapters[id];
        if (a && typeof a.matches === 'function' && a.matches(host)) return a;
      }
    }
    return null;
  }

  // Self-contained, READ-ONLY page scanner serialized via
  // chrome.scripting.executeScript({ func: ... }) on explicit user click.
  // Must NOT reference any outer variables: it runs in an isolated page world.
  function pageScanFunction() {
    function getAttr(el, n) {
      try { return el.getAttribute(n) || ''; } catch (e) { return ''; }
    }
    function visible(el) {
      try {
        if (el.isConnected === false) return false;
        if (getAttr(el, 'aria-hidden') === 'true') return false;
        var r = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
        if (r && r.width === 0 && r.height === 0 && el.offsetParent === null) return false;
        if (el.offsetParent === null) {
          var cr = typeof el.getClientRects === 'function' ? el.getClientRects() : [];
          if (!cr.length) return false;
        }
        return true;
      } catch (e) { return true; }
    }
    function label(el) {
      return (getAttr(el, 'placeholder') + ' ' + getAttr(el, 'data-placeholder') + ' ' +
        getAttr(el, 'aria-label') + ' ' + getAttr(el, 'title')).replace(/\s+/g, ' ').trim();
    }
    function isCE(el) {
      if (!el || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return false;
      if (el.isContentEditable === true) return true;
      var ce = null;
      try { ce = el.getAttribute('contenteditable'); } catch (e) { ce = null; }
      if (ce === null || ce === undefined) return false;
      ce = String(ce).toLowerCase();
      return ce === 'true' || ce === '' || ce === 'plaintext-only';
    }
    function textOf(el) {
      if (el.tagName === 'TEXTAREA') return typeof el.value === 'string' ? el.value : '';
      var t = (typeof el.innerText === 'string' && el.innerText.length) ? el.innerText : (el.textContent || '');
      return String(t).replace(/\u00a0/g, ' ').replace(/\r\n/g, '\n');
    }
    function score(el) {
      var tag = String(el.tagName || '').toUpperCase();
      if (tag !== 'TEXTAREA' && !isCE(el)) return -9999;
      var typ = getAttr(el, 'type').toLowerCase();
      if (typ === 'password' || typ === 'email' || typ === 'search' || typ === 'hidden') return -9999;
      var ro = false;
      try { ro = el.getAttribute('readonly') !== null; } catch (eRo) { ro = false; }
      if (el.disabled || el.readOnly || ro) return -9999;
      if (!visible(el)) return -9999;
      var l = label(el);
      if (/\b(password|email|username|verification code|web address|phone number)\b/i.test(l)) return -9999;
      if (/^\s*search\b/i.test(l) || /\b(chat title|rename chat|filter history)\b/i.test(l)) return -9999;
      try {
        if (typeof el.closest === 'function') {
          if (el.closest('[role="search"]')) return -9999;
          var f = el.closest('form');
          if (f && typeof f.querySelector === 'function' && f.querySelector('input[type="password"]')) return -9999;
        }
      } catch (e) { /* ignore */ }
      var s = 0;
      if (/\b(ask anything|ask a question|ask a follow[- ]?up|message|prompt|enter a prompt|type a message|ask)\b/i.test(l)) s += 70;
      if (getAttr(el, 'role') === 'textbox') s += 25;
      if (tag === 'TEXTAREA') s += 15;
      if (isCE(el)) s += 20;
      var cls = String(el.className || '') + ' ' + getAttr(el, 'id');
      if (/composer|prompt|chat-input|prosemirror|ql-editor/i.test(cls)) s += 30;
      return s;
    }

    var all = [];
    var selList = ['textarea', '[contenteditable]'];
    for (var s = 0; s < selList.length; s++) {
      var nodes;
      try { nodes = document.querySelectorAll(selList[s]); } catch (e) { nodes = []; }
      for (var i = 0; i < nodes.length; i++) {
        if (all.indexOf(nodes[i]) === -1) all.push(nodes[i]);
      }
    }

    var best = null;
    var bestScore = 0;
    for (var j = 0; j < all.length; j++) {
      var sc = score(all[j]);
      if (sc > bestScore) { bestScore = sc; best = all[j]; }
    }

    if (!best || bestScore < 60) {
      return {
        found: false,
        text: '',
        confidence: 'none',
        kind: 'none',
        reason: best ? 'Only low-confidence or non-prompt inputs found; refusing to touch them.' : 'No suitable prompt editor found on this page.'
      };
    }

    var txt = textOf(best);
    var tagName = String(best.tagName || '').toUpperCase();
    return {
      found: true,
      text: txt,
      confidence: bestScore >= 95 ? 'medium' : 'low',
      kind: tagName === 'TEXTAREA' ? 'textarea' : 'contenteditable',
      reason: 'Generic detection only (not a dedicated site integration). Review text before using.'
    };
  }

  WA.register = register;
  WA.createAdapter = createAdapter;
  WA.createDomMonitor = createDomMonitor;
  WA.detect = detect;
  WA.detectPlatform = detect;
  WA.findInput = findInput;
  WA.findScoredInput = findScoredInput;
  WA.isVisible = isVisible;
  WA.isContentEditable = isContentEditable;
  WA.isEditableTarget = isEditableTarget;
  WA.getEditorText = getEditorText;
  WA.setEditorText = setEditorText;
  WA.copyToClipboard = copyToClipboard;
  WA.hostMatches = hostMatches;
  WA.hostOf = hostOf;
  WA.stripHost = stripHost;
  WA.registry = WA;
  WA.pageScanFunction = pageScanFunction;
})(typeof globalThis !== 'undefined' ? globalThis : window);
