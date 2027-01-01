/**
 * contentScript.js
 * Universal prompt optimization controller for integrated AI platforms.
 *
 * - Uses platform adapters (ChatGPT, Claude, Gemini, AI Studio, DeepSeek,
 *   Copilot, Perplexity) for detection, editor lookup, extraction, insertion
 *   and dynamic UI monitoring.
 * - Honours the persistent master switch (settings.enabled):
 *   OFF tears down listeners, timers, MutationObservers, widgets and editor
 *   bindings completely; ON re-initializes cleanly. No background polling.
 * - Never silently overwrites the input:
 *   auto mode shows a debounced suggestion (Apply / Reject / Restore original),
 *   manual/both modes show an Approve / Reject / Restore comparison.
 *   A separate restore bar stays available after Apply/Approve.
 * - Conservative generic editor fallback inside supported hosts is explicitly
 *   labelled as fallback (never claimed as full site integration).
 * - Records aggregate-only events on Apply/Approve only (prompt text stored
 *   only when settings.storePrompts is true). Restore never records events.
 *
 * Classic script - no modules.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});

  // Persistent for page lifetime (one listener only; removed on page unload):
  var storageUnsub = null;
  var messageListenerRegistered = false;

  // Activation-scoped state (all cleaned up on deactivate):
  var isActive = false;
  var activationGen = 0;
  var settings = null;
  var mode = 'auto';
  var currentAdapter = null;
  var currentInput = null;
  var inputMeta = null; // { confidence, method, selectorMatched, fallbackUsed, editorType }
  var autoTimer = null;
  var lastSuggestionKey = null;
  var lastInput = null;
  var lastOriginal = null;
  var lastOptimized = null;
  var lastMode = 'automatic';
  var lastOptimizeMeta = null;
  var lastApplied = null; // { input, original, optimized } for post-apply restore
  var monitorHandle = null;
  var optimizeBtn = null;
  var widgetEl = null;
  var compareEl = null;
  var appliedBarEl = null;
  var boundInputs = []; // [{ el, fn, capture, gen }]
  var programmaticUntil = 0;
  var lastErrorMessage = null;

  // Bounded caches (cleared on teardown)
  var optCache = {};
  var optCacheKeys = [];
  var OPT_CACHE_MAX = 30;
  var rejectedPrompts = {};
  var rejectedKeys = [];
  var REJECT_MAX = 50;
  var lastStatusSignature = '';

  // History wrapping for SPA pushState/replaceState navigation
  var origPushState = null;
  var origReplaceState = null;
  var historyWrapped = false;

  // ------------------------------------------------------------------
  // Small utilities
  // ------------------------------------------------------------------
  function now() { return Date.now(); }

  function safeLocationHref() {
    try { return (global.location && global.location.href) || ''; } catch (e) { return ''; }
  }

  function isEditorConnected(el) {
    if (!el) return false;
    try {
      if (el.isConnected === false) return false;
      if (global.document && typeof global.document.contains === 'function' && global.document.body) {
        return global.document.contains(el);
      }
    } catch (e) { /* ignore */ }
    return true;
  }

  function rememberBounded(map, keysArr, key, val, max) {
    if (!key) return;
    if (!Object.prototype.hasOwnProperty.call(map, key)) {
      keysArr.push(key);
      while (keysArr.length > max) {
        var oldest = keysArr.shift();
        delete map[oldest];
      }
    }
    map[key] = val;
  }

  function optimizerOptions() {
    return {
      platform: currentAdapter ? currentAdapter.id : null,
      compressLogs: !!(settings && settings.compressLogs === true)
    };
  }

  function optimizeCached(text, options) {
    options = options || optimizerOptions();
    var pid = options.platform || 'generic';
    var cl = options.compressLogs === true ? '1' : '0';
    var key = pid + '|' + cl + '|' + text;
    if (Object.prototype.hasOwnProperty.call(optCache, key)) return optCache[key];
    var res = null;
    try {
      if (AI.PromptOptimizer && typeof AI.PromptOptimizer.optimizeWithValidation === 'function') {
        res = AI.PromptOptimizer.optimizeWithValidation(text, { platform: options.platform || null, compressLogs: options.compressLogs === true });
      }
    } catch (e) {
      lastErrorMessage = 'Optimizer error: ' + (e && e.message ? e.message : 'unknown');
      res = null;
    }
    if (res) rememberBounded(optCache, optCacheKeys, key, res, OPT_CACHE_MAX);
    return res;
  }

  function clearCaches() {
    optCache = {};
    optCacheKeys = [];
    rejectedPrompts = {};
    rejectedKeys = [];
    lastSuggestionKey = null;
  }

  // ------------------------------------------------------------------
  // Settings & messaging with background
  // ------------------------------------------------------------------
  function loadSettings(cb) {
    if (AI.Storage && typeof AI.Storage.getSettings === 'function') {
      AI.Storage.getSettings(function (s) {
        settings = s || {};
        mode = settings.mode || 'auto';
        if (cb) cb(settings);
      });
    } else {
      settings = settings || { enabled: true, mode: 'auto', autoSuggest: true, autoDebounceMs: 600 };
      if (cb) cb(settings);
    }
  }

  function reportStatus(force) {
    if (!settings) return;
    var st = buildStatus();
    var sig = [
      st.state, st.enabled, st.platform, st.inputFound, st.editorType,
      st.confidence, st.integrationStatus, st.mode, st.autoSuggest, st.autoActive, st.lastError || ''
    ].join('|');
    if (!force && sig === lastStatusSignature) return;
    lastStatusSignature = sig;
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        var payload = { type: 'ats.statusReport', status: st };
        var ret = chrome.runtime.sendMessage(payload, function () {
          try { void chrome.runtime.lastError; } catch (e) { /* ignore */ }
        });
        if (ret && typeof ret.catch === 'function') ret.catch(function () {});
      }
    } catch (e) { /* extension context may be invalidated */ }
  }

  function buildStatus() {
    var enabled = !settings || settings.enabled !== false;
    var platformId = currentAdapter ? currentAdapter.id : null;
    var platformName = currentAdapter ? currentAdapter.name : null;
    if (!platformName && AI.Platforms && AI.Platforms.detectFromUrl) {
      var entry = AI.Platforms.detectFromUrl(safeLocationHref());
      if (entry) platformName = entry.name;
    }

    var supportedHost = !!currentAdapter;
    var inputFound = !!(supportedHost && currentInput && isEditorConnected(currentInput));
    var autoActive = !!(enabled && supportedHost && settings && settings.autoSuggest !== false && (mode === 'auto' || mode === 'both'));
    var stateStr = 'starting';
    var integrationStatus = 'starting';

    if (!enabled || !isActive) {
      stateStr = 'disabled';
      integrationStatus = 'disabled';
    } else if (!supportedHost) {
      stateStr = 'unsupported';
      integrationStatus = 'unsupported-website';
    } else if (lastErrorMessage) {
      stateStr = 'error';
      integrationStatus = 'integration-error';
    } else if (inputFound) {
      stateStr = 'active';
      if (!currentAdapter) {
        integrationStatus = 'fallback-generic';
      } else if (inputMeta && inputMeta.fallbackUsed) {
        integrationStatus = 'fallback-generic';
      } else {
        integrationStatus = 'ready';
      }
    } else {
      stateStr = 'warning';
      integrationStatus = currentAdapter ? 'editor-not-found' : 'unsupported-website';
    }

    return {
      ok: true,
      state: stateStr,
      enabled: enabled,
      active: isActive && enabled,
      platform: platformId,
      platformName: platformName,
      url: safeLocationHref(),
      inputFound: inputFound,
      editorType: inputMeta ? inputMeta.editorType : 'none',
      confidence: inputMeta ? inputMeta.confidence : 'none',
      detectionMethod: inputMeta ? inputMeta.method : 'none',
      fallbackUsed: !!(inputMeta && inputMeta.fallbackUsed),
      integrationStatus: integrationStatus,
      mode: mode,
      autoSuggest: !settings || settings.autoSuggest !== false,
      autoActive: autoActive,
      autoDebounceMs: settings && typeof settings.autoDebounceMs === 'number' ? settings.autoDebounceMs : 600,
      lastError: lastErrorMessage || null,
      reason: lastErrorMessage || (inputFound ? (inputMeta && inputMeta.fallbackUsed ? 'Using generic prompt-box detection fallback (not a dedicated selector match).' : '') : (enabled ? 'Prompt editor not detected yet.' : 'Extension disabled by master switch.'))
    };
  }

  // ------------------------------------------------------------------
  // Editor lookup (adapter-first, then conservative generic fallback)
  // ------------------------------------------------------------------
  function genericFallbackInfo() {
    var WA = AI.WebsiteAdapters;
    if (!WA || typeof WA.findScoredInput !== 'function') return { element: null };
    return WA.findScoredInput(global.document, {
      generic: true,
      minScore: 80,
      positiveLabels: /\b(ask anything|ask a question|ask a follow[- ]?up|message|enter a prompt|prompt|type a message|message .*)\b/i
    });
  }

  function resolveEditor() {
    var WA = AI.WebsiteAdapters;
    var info = null;
    if (currentAdapter && typeof currentAdapter.findInputInfo === 'function') {
      try { info = currentAdapter.findInputInfo(global.document); } catch (e) { info = null; }
    } else if (currentAdapter && typeof currentAdapter.findInput === 'function') {
      try {
        var el0 = currentAdapter.findInput(global.document);
        info = { element: el0, confidence: el0 ? 'medium' : 'none', method: 'adapter', selectorMatched: false };
      } catch (e2) { info = null; }
    }

    if (info && info.element) {
      // Selector-verified adapter match = ready; heuristic-only match = generic fallback.
      var selOk = !!info.selectorMatched;
      return {
        element: info.element,
        meta: {
          confidence: info.confidence || 'medium',
          method: info.method || 'adapter',
          selectorMatched: selOk,
          fallbackUsed: !selOk,
          editorType: String(info.element.tagName || '').toUpperCase() === 'TEXTAREA' ? 'textarea' : 'contenteditable'
        }
      };
    }

    // Conservative generic fallback ONLY on supported platform hosts where an
    // adapter is loaded, and only for high-score prompt-labelled boxes.
    if (!currentAdapter) return { element: null, meta: null };
    var gen = genericFallbackInfo();
    if (gen && gen.element) {
      return {
        element: gen.element,
        meta: {
          confidence: gen.confidence || 'medium',
          method: 'generic-fallback',
          selectorMatched: false,
          fallbackUsed: true,
          editorType: String(gen.element.tagName || '').toUpperCase() === 'TEXTAREA' ? 'textarea' : 'contenteditable'
        }
      };
    }

    void WA;
    return { element: null, meta: null };
  }

  function getInputText(input) {
    if (!input) return '';
    if (AI.WebsiteAdapters && typeof AI.WebsiteAdapters.getEditorText === 'function') {
      return AI.WebsiteAdapters.getEditorText(input);
    }
    if (input.tagName === 'TEXTAREA') return input.value || '';
    return input.innerText || input.textContent || '';
  }

  function writeInput(input, text) {
    if (!input) return { ok: false };
    programmaticUntil = now() + 300;
    var res = null;
    try {
      if (currentAdapter && typeof currentAdapter.setPrompt === 'function') {
        res = currentAdapter.setPrompt(input, text);
      }
    } catch (e) { res = null; }
    if (!res || res.ok === undefined) {
      if (AI.WebsiteAdapters && typeof AI.WebsiteAdapters.setEditorText === 'function') {
        res = AI.WebsiteAdapters.setEditorText(input, text);
      }
    }
    // Extra suppression window so framework re-renders do not retrigger auto.
    programmaticUntil = now() + 300;
    return res || { ok: false };
  }

  // ------------------------------------------------------------------
  // Input binding & teardown
  // ------------------------------------------------------------------
  function bindInput(input, gen) {
    if (!input || !input.addEventListener) return;
    for (var i = 0; i < boundInputs.length; i++) {
      if (boundInputs[i].el === input && boundInputs[i].gen === gen) return;
    }
    var isTextarea = String(input.tagName || '').toUpperCase() === 'TEXTAREA';
    var capture = !isTextarea;
    var fn = function () {
      if (!isActive || gen !== activationGen) return;
      onPromptChanged(input);
    };
    input.addEventListener('input', fn, capture);
    boundInputs.push({ el: input, fn: fn, capture: capture, gen: gen });
    try {
      if (input.setAttribute) input.setAttribute('data-ats-bound', '1');
    } catch (e) { /* ignore */ }
  }

  function unbindInputEntry(entry) {
    try {
      if (entry.el && entry.el.removeEventListener) {
        entry.el.removeEventListener('input', entry.fn, entry.capture);
      }
    } catch (e) { /* ignore */ }
    try {
      var el = entry.el;
      if (el) {
        if (typeof el.removeAttribute === 'function') el.removeAttribute('data-ats-bound');
        else if (el.attributes) delete el.attributes['data-ats-bound'];
      }
    } catch (e2) { /* ignore */ }
  }

  function unbindAllInputs() {
    for (var i = 0; i < boundInputs.length; i++) unbindInputEntry(boundInputs[i]);
    boundInputs = [];
    currentInput = null;
    inputMeta = null;
  }

  function unbindOtherInputs(keepEl) {
    var kept = [];
    for (var i = 0; i < boundInputs.length; i++) {
      if (boundInputs[i].el === keepEl && boundInputs[i].gen === activationGen) kept.push(boundInputs[i]);
      else unbindInputEntry(boundInputs[i]);
    }
    boundInputs = kept;
  }

  function checkForInput() {
    if (!isActive || !settings || settings.enabled === false) return null;
    if (!currentAdapter) {
      unbindAllInputs();
      syncFloatingButtons();
      reportStatus(false);
      return null;
    }
    var resolved = resolveEditor();
    var input = resolved.element;
    if (input !== currentInput) {
      unbindAllInputs();
      currentInput = input;
      inputMeta = resolved.meta;
      if (currentInput) bindInput(currentInput, activationGen);
    } else {
      inputMeta = resolved.meta;
    }
    syncFloatingButtons();
    reportStatus(false);
    return currentInput;
  }

  function syncFloatingButtons() {
    if (!isActive || !settings || settings.enabled === false || !currentAdapter) {
      removeOptimizeButton();
      return;
    }
    if (mode === 'manual' || mode === 'both') ensureOptimizeButton();
    else removeOptimizeButton();
  }

  // ------------------------------------------------------------------
  // User input & automatic mode
  // ------------------------------------------------------------------
  function onPromptChanged(sourceEl) {
    if (!isActive || settings.enabled === false) return;
    if (now() < programmaticUntil) return;
    // If programmatic insertion produced a different value event later, ignore.
    if (sourceEl && currentInput && sourceEl !== currentInput) return;
    scheduleAuto();
  }

  function scheduleAuto() {
    if (!isActive || !settings || settings.enabled === false) return;
    if (mode !== 'auto' && mode !== 'both') return;
    if (settings.autoSuggest === false) return;
    if (now() < programmaticUntil) return;
    if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
    var delay = typeof settings.autoDebounceMs === 'number' ? settings.autoDebounceMs : 600;
    if (delay < 50) delay = 50;
    autoTimer = setTimeout(runAutoCheck, delay);
  }

  function runAutoCheck() {
    if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
    if (!isActive || !settings || settings.enabled === false) return;
    if (now() < programmaticUntil) return;
    var input = currentInput || checkForInput();
    if (!input || !isEditorConnected(input)) return;
    var original = getInputText(input);
    if (!original || original.trim() === '') return;
    if (original === lastSuggestionKey) return;
    if (rejectedPrompts[original]) return;

    var result = optimizeCached(original, optimizerOptions());
    if (!result || !result.changed || result.text === original) return;

    lastInput = input;
    lastOriginal = original;
    lastOptimized = result.text;
    lastMode = 'automatic';
    lastOptimizeMeta = result;
    lastSuggestionKey = original;
    showSuggestionWidget();
  }

  // ------------------------------------------------------------------
  // Suggestion widget (automatic quick suggestion)
  // ------------------------------------------------------------------
  function estimatePairFor(original, optimized) {
    if (AI.TokenEstimator && typeof AI.TokenEstimator.estimatePair === 'function') {
      var pid = currentAdapter ? currentAdapter.id : null;
      return AI.TokenEstimator.estimatePair(original, optimized, pid);
    }
    return { originalTokens: 0, optimizedTokens: 0, savedTokens: 0, savedPercent: 0 };
  }

  function findPlatformId() {
    return currentAdapter ? currentAdapter.id : 'manual';
  }

  function recordEvent(original, optimized, usedMode) {
    if (original === optimized) return;
    if (!AI.Storage || typeof AI.Storage.addEvent !== 'function') return;
    var platform = findPlatformId();
    var pair = estimatePairFor(original, optimized);
    var event = {
      id: 'evt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      timestamp: Date.now(),
      platform: platform,
      mode: usedMode,
      originalTokens: pair.originalTokens,
      optimizedTokens: pair.optimizedTokens,
      savedTokens: pair.savedTokens,
      savedPercent: pair.savedPercent
    };
    if (inputMeta && inputMeta.fallbackUsed) event.fallbackUsed = true;
    if (settings && settings.storePrompts) {
      event.originalText = original;
      event.optimizedText = optimized;
    }
    AI.Storage.addEvent(event);
  }

  function explanationHtmlFor(original, optimized) {
    try {
      if (AI.PromptOptimizer && typeof AI.PromptOptimizer.buildExplanationHtml === 'function') {
        var meta = (lastOptimizeMeta && original === lastOriginal && optimized === (lastOptimizeMeta.text || lastOptimized))
          ? lastOptimizeMeta
          : null;
        var resObj = meta || {
          text: optimized,
          changed: original !== optimized,
          reason: original !== optimized ? 'ok' : 'no-change',
          validation: (AI.ValidationEngine && typeof AI.ValidationEngine.validate === 'function')
            ? AI.ValidationEngine.validate(original, optimized, { compressLogs: !!(settings && settings.compressLogs === true) })
            : null,
          stats: estimatePairFor(original, optimized)
        };
        return AI.PromptOptimizer.buildExplanationHtml(original, resObj, optimizerOptions());
      }
    } catch (e) { /* explanation must never break widget rendering */ }
    return '';
  }

  function markCopied(btn) {
    try { if (btn) btn.textContent = 'Copied!'; } catch (e) { /* ignore */ }
  }

  function fallbackCopy(text, btn) {
    try {
      if (global.document && typeof global.document.execCommand === 'function' &&
          typeof global.document.createElement === 'function') {
        var ta = global.document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('aria-hidden', 'true');
        var host = global.document.body || global.document.documentElement;
        host.appendChild(ta);
        if (typeof ta.select === 'function') ta.select();
        global.document.execCommand('copy');
        host.removeChild(ta);
        markCopied(btn);
      }
    } catch (e) { /* ignore clipboard fallback failure */ }
  }

  function copyTextToClipboard(text, btn) {
    if (typeof text !== 'string') return;
    try {
      var nav = (typeof navigator !== 'undefined' && navigator) ? navigator : (global && global.navigator);
      if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
        var p = nav.clipboard.writeText(text);
        if (p && typeof p.then === 'function') {
          p.then(function () { markCopied(btn); }, function () { fallbackCopy(text, btn); });
          return;
        }
        markCopied(btn);
        return;
      }
    } catch (e) { /* fall through */ }
    fallbackCopy(text, btn);
  }

  // Copy actions NEVER record optimization events and never alter the input.
  function handleCopyAct(act, btn, pair) {
    if (act === 'copy-original') { copyTextToClipboard(pair.original || '', btn); return true; }
    if (act === 'copy-optimized') { copyTextToClipboard(pair.optimized || '', btn); return true; }
    return false;
  }

  function ensureWidget() {
    var host = global.document.body || global.document.documentElement;
    if (!widgetEl || widgetEl.parentNode !== host) {
      widgetEl = global.document.createElement('div');
      widgetEl.id = 'ats-suggestion-widget';
      widgetEl.className = 'ats-widget';
      widgetEl.setAttribute('aria-live', 'polite');
      host.appendChild(widgetEl);
      widgetEl.addEventListener('click', function (ev) {
        var target = ev.target;
        var btn = target && typeof target.closest === 'function' ? target.closest('[data-act]') : null;
        if (!btn) return;
        var act = btn.getAttribute('data-act');
        if (handleCopyAct(act, btn, { original: lastOriginal, optimized: lastOptimized })) return;
        if (act === 'apply') applySuggestion();
        else if (act === 'reject') rejectSuggestion();
        else if (act === 'restore') restoreOriginal();
      });
    }
    return widgetEl;
  }

  function removeNode(el) {
    if (el && el.parentNode) {
      try { el.parentNode.removeChild(el); } catch (e) { /* ignore */ }
    }
  }

  function hideWidget() { removeNode(widgetEl); widgetEl = null; }
  function hideCompare() { removeNode(compareEl); compareEl = null; }
  function hideAppliedBar() { removeNode(appliedBarEl); appliedBarEl = null; }

  function showSuggestionWidget() {
    if (!isActive || lastOriginal === null || lastOriginal === undefined) return;
    var w = ensureWidget();
    var isLight = settings && settings.theme === 'light';
    w.className = 'ats-widget' + (isLight ? ' ats-light' : '');
    var pair = estimatePairFor(lastOriginal, lastOptimized);
    var expl = explanationHtmlFor(lastOriginal, lastOptimized);
    w.innerHTML =
      '<div class="ats-widget-title">AI Token Saver - suggestion</div>' +
      '<div class="ats-widget-sub">Nothing changes until you click Apply.</div>' +
      '<div class="ats-widget-stats">' +
      'Original: ' + pair.originalTokens + ' tokens<br>' +
      'Optimized: ' + pair.optimizedTokens + ' tokens<br>' +
      'Estimated saved: ' + pair.savedTokens + ' tokens (' + pair.savedPercent + '%)</div>' +
      '<div class="ats-widget-explain">' + expl + '</div>' +
      '<div class="ats-widget-actions">' +
      '<button type="button" data-act="apply">Apply (Accept)</button>' +
      '<button type="button" data-act="reject">Reject</button>' +
      '<button type="button" data-act="restore">Restore original</button>' +
      '</div>' +
      '<div class="ats-widget-actions ats-widget-copy-actions">' +
      '<button type="button" data-act="copy-original">Copy original</button>' +
      '<button type="button" data-act="copy-optimized">Copy optimized</button>' +
      '</div>' +
      '<div class="ats-widget-note">Approximate offline estimates, not billing figures.</div>';
  }

  function showAppliedBar() {
    if (!lastApplied || !isActive) return;
    var host = global.document.body || global.document.documentElement;
    if (!appliedBarEl || appliedBarEl.parentNode !== host) {
      appliedBarEl = global.document.createElement('div');
      appliedBarEl.id = 'ats-applied-bar';
      appliedBarEl.className = 'ats-widget ats-applied-bar';
      appliedBarEl.setAttribute('aria-live', 'polite');
      host.appendChild(appliedBarEl);
      appliedBarEl.addEventListener('click', function (ev) {
        var target = ev.target;
        var btn = target && typeof target.closest === 'function' ? target.closest('[data-act]') : null;
        if (!btn) return;
        var act = btn.getAttribute('data-act');
        var pairText = lastApplied ? { original: lastApplied.original, optimized: lastApplied.optimized } : { original: lastOriginal, optimized: lastOptimized };
        if (handleCopyAct(act, btn, pairText)) return;
        if (act === 'restore-applied') restoreAppliedOriginal();
        else if (act === 'dismiss-applied') hideAppliedBar();
      });
    }
    appliedBarEl.className = 'ats-widget ats-applied-bar' + (settings && settings.theme === 'light' ? ' ats-light' : '');
    var pair = estimatePairFor(lastApplied.original, lastApplied.optimized);
    appliedBarEl.innerHTML =
      '<div class="ats-widget-title">Optimized prompt applied</div>' +
      '<div class="ats-widget-stats">Estimated saved: ' + pair.savedTokens +
      ' tokens (' + pair.savedPercent + '%)</div>' +
      '<div class="ats-widget-explain">' + explanationHtmlFor(lastApplied.original, lastApplied.optimized) + '</div>' +
      '<div class="ats-widget-actions">' +
      '<button type="button" data-act="restore-applied">Restore original</button>' +
      '<button type="button" data-act="dismiss-applied">Dismiss</button>' +
      '</div>' +
      '<div class="ats-widget-actions ats-widget-copy-actions">' +
      '<button type="button" data-act="copy-original">Copy original</button>' +
      '<button type="button" data-act="copy-optimized">Copy optimized</button>' +
      '</div>' +
      '<div class="ats-widget-note">Restoring puts your original text back into the input box; it cannot unsend a prompt already sent.</div>';
  }

  function restoreAppliedOriginal() {
    if (!lastApplied) return;
    var target = isEditorConnected(lastApplied.input) ? lastApplied.input : checkForInput();
    if (target) writeInput(target, lastApplied.original);
    lastSuggestionKey = lastApplied.original;
    hideAppliedBar();
    reportStatus(false);
  }

  function applySuggestion() {
    if (!isActive || !lastInput || lastOriginal === undefined || lastOriginal === null || lastOptimized === undefined) return;
    var target = isEditorConnected(lastInput) ? lastInput : checkForInput();
    if (!target) { hideWidget(); return; }
    var res = writeInput(target, lastOptimized);
    if (res && res.ok === false) {
      lastErrorMessage = 'Could not safely write to this editor; original left unchanged.';
      reportStatus(true);
      return;
    }
    lastErrorMessage = null;
    if (lastOptimized !== lastOriginal) recordEvent(lastOriginal, lastOptimized, lastMode);
    lastApplied = { input: target, original: lastOriginal, optimized: lastOptimized };
    hideWidget();
    hideCompare();
    showAppliedBar();
    reportStatus(true);
  }

  function rejectSuggestion() {
    if (lastOriginal) rememberBounded(rejectedPrompts, rejectedKeys, lastOriginal, true, REJECT_MAX);
    hideWidget();
  }

  function restoreOriginal() {
    var target = isEditorConnected(lastInput) ? lastInput : checkForInput();
    if (target && lastOriginal !== undefined && lastOriginal !== null) {
      writeInput(target, lastOriginal);
    }
    hideWidget();
  }

  // ------------------------------------------------------------------
  // Manual mode & comparison overlay
  // ------------------------------------------------------------------
  function ensureOptimizeButton() {
    if (!isActive) return null;
    if (optimizeBtn && optimizeBtn.parentNode) return optimizeBtn;
    var host = global.document.body || global.document.documentElement;
    var btn = global.document.createElement('button');
    btn.id = 'ats-optimize-btn';
    btn.className = 'ats-optimize-btn';
    btn.textContent = 'Optimize prompt';
    btn.setAttribute('type', 'button');
    btn.setAttribute('aria-label', 'Optimize prompt');
    host.appendChild(btn);
    btn.addEventListener('click', function () {
      runManualOptimization();
    });
    optimizeBtn = btn;
    return btn;
  }

  function removeOptimizeButton() {
    removeNode(optimizeBtn);
    optimizeBtn = null;
  }

  function runManualOptimization() {
    if (!isActive || !settings || settings.enabled === false) {
      return { ok: false, reason: 'disabled' };
    }
    if (!currentAdapter) return { ok: false, reason: 'unsupported-site' };
    lastErrorMessage = null;
    checkForInput();
    var input = currentInput;
    if (!input || !isEditorConnected(input)) {
      return { ok: false, reason: 'editor-not-found' };
    }
    var original = getInputText(input);
    if (!original || original.trim() === '') {
      return { ok: false, reason: 'empty-prompt' };
    }
    var result = optimizeCached(original, optimizerOptions());
    var optimized = (result && result.changed && result.text) ? result.text : original;
    lastInput = input;
    lastOriginal = original;
    lastOptimized = optimized;
    lastMode = 'manual';
    lastOptimizeMeta = result;
    lastSuggestionKey = original;

    var pair = estimatePairFor(original, optimized);
    showCompare(original, optimized, !!result && result.changed);
    reportStatus(false);
    return {
      ok: true,
      shown: true,
      changed: optimized !== original,
      reason: (result && result.reason) || (optimized !== original ? 'ok' : 'no-change'),
      originalTokens: pair.originalTokens,
      optimizedTokens: pair.optimizedTokens,
      savedTokens: pair.savedTokens,
      savedPercent: pair.savedPercent
    };
  }

  function showCompare(original, optimized, changed) {
    var host = global.document.body || global.document.documentElement;
    if (!compareEl || compareEl.parentNode !== host) {
      compareEl = global.document.createElement('div');
      compareEl.id = 'ats-compare-overlay';
      compareEl.className = 'ats-compare-overlay';
      host.appendChild(compareEl);
      compareEl.addEventListener('click', function (ev) {
        var target = ev.target;
        var btn = target && typeof target.closest === 'function' ? target.closest('[data-act]') : null;
        if (!btn) return;
        var act = btn.getAttribute('data-act');
        if (handleCopyAct(act, btn, { original: lastOriginal, optimized: lastOptimized })) return;
        if (act === 'approve') approveComparison();
        else if (act === 'reject') rejectComparison();
        else if (act === 'restore') restoreComparison();
      });
    }
    var isLight = settings && settings.theme === 'light';
    compareEl.className = 'ats-compare-overlay' + (isLight ? ' ats-light' : '');
    var pair = estimatePairFor(original, optimized);
    var expl = explanationHtmlFor(original, optimized);
    var html =
      '<div class="ats-compare-panel" role="dialog" aria-label="Optimization comparison">' +
      '<h3>Optimization comparison</h3>' +
      '<div class="ats-compare-disclaimer">Input is unchanged until you click Approve. Token counts are approximate offline estimates.</div>' +
      '<label for="ats-compare-original">Original</label>' +
      '<textarea id="ats-compare-original" readonly></textarea>' +
      '<label for="ats-compare-optimized">Optimized</label>' +
      '<textarea id="ats-compare-optimized" readonly></textarea>' +
      '<div class="ats-compare-stats">' +
      'Original: ' + pair.originalTokens + ' tokens<br>' +
      'Optimized: ' + pair.optimizedTokens + ' tokens<br>' +
      'Estimated saved: ' + pair.savedTokens + ' tokens (' + pair.savedPercent + '%)' +
      (changed ? '' : '<br>No safe reduction found - original text preserved.') +
      '</div>' +
      '<div class="ats-compare-explain">' + expl + '</div>' +
      '<div class="ats-compare-actions">' +
      '<button type="button" data-act="approve">Approve (Accept)</button>' +
      '<button type="button" data-act="reject">Reject</button>' +
      '<button type="button" data-act="restore">Restore original</button>' +
      '</div>' +
      '<div class="ats-compare-actions">' +
      '<button type="button" data-act="copy-original">Copy original</button>' +
      '<button type="button" data-act="copy-optimized">Copy optimized</button>' +
      '</div>' +
      '</div>';
    compareEl.innerHTML = html;
    var ta1 = compareEl.querySelector('#ats-compare-original');
    var ta2 = compareEl.querySelector('#ats-compare-optimized');
    if (ta1) ta1.value = original;
    if (ta2) ta2.value = optimized;
  }

  function approveComparison() {
    if (!isActive || !lastInput || lastOriginal === null || lastOriginal === undefined) return;
    var target = isEditorConnected(lastInput) ? lastInput : checkForInput();
    if (!target) { hideCompare(); return; }
    if (lastOptimized !== lastOriginal) {
      var res = writeInput(target, lastOptimized);
      if (res && res.ok === false) {
        lastErrorMessage = 'Could not safely write to this editor; original left unchanged.';
        reportStatus(true);
        return;
      }
      lastErrorMessage = null;
      recordEvent(lastOriginal, lastOptimized, lastMode);
      lastApplied = { input: target, original: lastOriginal, optimized: lastOptimized };
    } else {
      lastApplied = null;
      hideAppliedBar();
    }
    lastSuggestionKey = lastOriginal;
    hideCompare();
    hideWidget();
    if (lastApplied && lastApplied.optimized !== lastApplied.original) showAppliedBar();
    reportStatus(true);
  }

  function rejectComparison() {
    if (lastOriginal) rememberBounded(rejectedPrompts, rejectedKeys, lastOriginal, true, REJECT_MAX);
    hideCompare();
  }

  function restoreComparison() {
    var target = isEditorConnected(lastInput) ? lastInput : checkForInput();
    if (target && lastOriginal !== undefined && lastOriginal !== null) {
      writeInput(target, lastOriginal);
    }
    hideCompare();
  }

  // ------------------------------------------------------------------
  // Dynamic UI monitoring & SPA navigation (no polling loops)
  // ------------------------------------------------------------------
  function startMonitoring() {
    stopMonitoring();
    var cb = function (info) {
      if (!isActive) return;
      checkForInput();
      if (info && info.reason === 'navigation') onNavigation();
    };
    try {
      if (currentAdapter && typeof currentAdapter.observe === 'function') {
        monitorHandle = currentAdapter.observe(cb, global.document);
      } else if (AI.WebsiteAdapters && typeof AI.WebsiteAdapters.createDomMonitor === 'function') {
        var pseudoAdapter = { observeDebounceMs: 150 };
        monitorHandle = AI.WebsiteAdapters.createDomMonitor(pseudoAdapter, cb, global.document);
      }
    } catch (e) { monitorHandle = null; }

    // Wrap pushState / replaceState so same-document route changes that don't
    // immediately mutate body still update editor & icon state.
    try {
      var hist = global.history;
      if (hist && typeof hist.pushState === 'function' && typeof hist.replaceState === 'function' && !historyWrapped) {
        origPushState = hist.pushState;
        origReplaceState = hist.replaceState;
        hist.pushState = function () {
          var r = origPushState.apply(this, arguments);
          onHistoryChange();
          return r;
        };
        hist.replaceState = function () {
          var r = origReplaceState.apply(this, arguments);
          onHistoryChange();
          return r;
        };
        historyWrapped = true;
      }
    } catch (eH) { /* ignore */ }

    try {
      if (typeof global.addEventListener === 'function') {
        global.addEventListener('popstate', onPopState, false);
        global.addEventListener('hashchange', onPopState, false);
      }
    } catch (eW) { /* ignore */ }
  }

  function onHistoryChange() { scheduleNavigationCheck(); }
  function onPopState() { scheduleNavigationCheck(); }

  var navTimer = null;
  function scheduleNavigationCheck() {
    if (!isActive || navTimer) return;
    navTimer = setTimeout(function () {
      navTimer = null;
      if (!isActive) return;
      onNavigation();
    }, 50);
  }

  var lastSeenHref = '';
  function onNavigation() {
    var href = safeLocationHref();
    if (href !== lastSeenHref) {
      // Route changed: drop previous view's suggestion key so fresh chats are evaluated.
      lastSuggestionKey = null;
      if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
    }
    lastSeenHref = href;
    // Re-detect platform adapter if hostname changed within same document.
    if (AI.WebsiteAdapters && typeof AI.WebsiteAdapters.detect === 'function') {
      var nextAdapter = AI.WebsiteAdapters.detect(href);
      if (nextAdapter !== currentAdapter) {
        if (currentAdapter && typeof currentAdapter.cleanup === 'function') {
          try { currentAdapter.cleanup(); } catch (e) { /* ignore */ }
        }
        currentAdapter = nextAdapter || null;
      }
    }
    hideWidget();
    hideCompare();
    hideAppliedBar();
    checkForInput();
    reportStatus(true);
  }

  function stopMonitoring() {
    if (navTimer) { clearTimeout(navTimer); navTimer = null; }
    if (monitorHandle && typeof monitorHandle.stop === 'function') {
      try { monitorHandle.stop(); } catch (e) { /* ignore */ }
    }
    monitorHandle = null;
    if (currentAdapter && typeof currentAdapter.cleanup === 'function') {
      try { currentAdapter.cleanup(); } catch (e2) { /* ignore */ }
    }
    try {
      if (typeof global.removeEventListener === 'function') {
        global.removeEventListener('popstate', onPopState, false);
        global.removeEventListener('hashchange', onPopState, false);
      }
    } catch (eR) { /* ignore */ }
    if (historyWrapped && global.history) {
      try {
        if (origPushState) global.history.pushState = origPushState;
        if (origReplaceState) global.history.replaceState = origReplaceState;
      } catch (eHist) { /* ignore */ }
    }
    origPushState = null;
    origReplaceState = null;
    historyWrapped = false;
  }

  // ------------------------------------------------------------------
  // Activation / Deactivation (master switch)
  // ------------------------------------------------------------------
  function activate() {
    if (isActive && settings && settings.enabled !== false) return;
    isActive = true;
    activationGen++;
    lastErrorMessage = null;
    lastStatusSignature = '';
    clearCaches();

    try {
      currentAdapter = (AI.WebsiteAdapters && AI.WebsiteAdapters.detect)
        ? AI.WebsiteAdapters.detect(safeLocationHref())
        : null;
    } catch (e) { currentAdapter = null; }
    lastSeenHref = safeLocationHref();

    checkForInput();
    startMonitoring();
    syncFloatingButtons();
    reportStatus(true);
  }

  function deactivate() {
    isActive = false;
    activationGen++;
    if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
    stopMonitoring();
    unbindAllInputs();
    removeOptimizeButton();
    hideWidget();
    hideCompare();
    hideAppliedBar();
    clearCaches();
    lastInput = null;
    lastOriginal = null;
    lastOptimized = null;
    lastApplied = null;
    lastOptimizeMeta = null;
    lastStatusSignature = '';
    reportStatus(true);
  }

  function applyEnabledState() {
    var enabled = !settings || settings.enabled !== false;
    if (enabled) {
      if (isActive) {
        // Already active: refresh mode-dependent UI and re-check settings-driven behaviour.
        syncFloatingButtons();
        checkForInput();
        reportStatus(false);
      } else {
        activate();
      }
    } else {
      deactivate();
    }
  }

  // ------------------------------------------------------------------
  // Messaging (popup / background)
  // ------------------------------------------------------------------
  function onMessageListener(msg, sender, sendResponse) {
    if (!msg || typeof msg.type !== 'string') return false;

    if (msg.type === 'getPlatform') {
      sendResponse({ platform: currentAdapter ? currentAdapter.id : null, platformName: currentAdapter ? currentAdapter.name : null });
      return true;
    }
    if (msg.type === 'getCurrentPrompt') {
      var enabled = !settings || settings.enabled !== false;
      if (!enabled) { sendResponse({ prompt: null, disabled: true }); return true; }
      var inp = (currentInput && isEditorConnected(currentInput)) ? currentInput : (isActive ? checkForInput() : null);
      sendResponse({ prompt: inp ? getInputText(inp) : null });
      return true;
    }
    if (msg.type === 'getLastSuggestion') {
      sendResponse({
        suggestion: (lastOriginal !== undefined && lastOriginal !== null && lastOptimized !== undefined && lastOptimized !== null)
          ? { original: lastOriginal, optimized: lastOptimized } : null
      });
      return true;
    }
    if (msg.type === 'ats.getStatus' || msg.type === 'getIntegrationStatus') {
      if (!settings) {
        loadSettings(function () { sendResponse(buildStatus()); });
        return true;
      }
      if (isActive && settings.enabled !== false) {
        // Refresh input presence without mutating anything.
        var fresh = checkForInput();
        void fresh;
      }
      sendResponse(buildStatus());
      return true;
    }
    if (msg.type === 'runManualOptimize' || msg.type === 'ats.runManualOptimize') {
      var run = function () { sendResponse(runManualOptimization()); };
      if (!settings) loadSettings(run);
      else run();
      return true;
    }
    if (msg.type === 'ats.restoreApplied') {
      restoreAppliedOriginal();
      sendResponse({ ok: true });
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------
  // Init
  // ------------------------------------------------------------------
  function init() {
    if (typeof document === 'undefined') return;

    if (!messageListenerRegistered && typeof chrome !== 'undefined' && chrome.runtime &&
        chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
      chrome.runtime.onMessage.addListener(onMessageListener);
      messageListenerRegistered = true;
    }

    if (AI.Storage && typeof AI.Storage.onChange === 'function' && !storageUnsub) {
      storageUnsub = AI.Storage.onChange(function (changes, areaName) {
        if (areaName && areaName !== 'local') return;
        // Ignore event-only writes (recording history must not re-init UI).
        if (changes && !changes['ats.settings']) return;
        optCache = {};
        optCacheKeys = [];
        loadSettings(function () { applyEnabledState(); });
      });
    }

    loadSettings(function () {
      applyEnabledState();
    });

    try {
      if (typeof global.addEventListener === 'function') {
        global.addEventListener('pagehide', function () {
          deactivate();
          if (typeof storageUnsub === 'function') { try { storageUnsub(); } catch (e) { /* ignore */ } storageUnsub = null; }
          try {
            if (messageListenerRegistered && chrome.runtime.onMessage && typeof chrome.runtime.onMessage.removeListener === 'function') {
              chrome.runtime.onMessage.removeListener(onMessageListener);
            }
          } catch (eMsg) { /* ignore */ }
          messageListenerRegistered = false;
        }, { once: true });
      }
    } catch (e) { /* ignore */ }
  }

  // Expose internal lifecycle for diagnostics/tests via non-enumerable-safe plain object
  if (typeof global !== 'undefined') {
    try {
      global.__ATS_CONTENT_TEST__ = {
        activate: activate,
        deactivate: deactivate,
        buildStatus: buildStatus,
        isActive: function () { return isActive; }
      };
    } catch (e) { /* ignore */ }
  }

  if (typeof document !== 'undefined' && document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
