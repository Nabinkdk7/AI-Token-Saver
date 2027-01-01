/**
 * popup.js
 * Popup UI logic:
 *  - Persistent ON/OFF master switch (settings.enabled via AI.Storage).
 *  - Real platform, integration and automatic-status readout from the
 *    active tab's content script (never fakes ON for unreachable/unsupported).
 *  - Mode selector, autoSuggest / storePrompts toggles, light/dark theme.
 *  - Manual Optimize button (triggers on-page comparison via content script)
 *    plus universal manual copy-and-optimize and read-only generic page scan.
 *  - Never puts prompt text in URLs, console logs or background messages.
 * Classic script - no modules.
 */
(function () {
  'use strict';

  var A = (typeof AI !== 'undefined') ? AI : null;
  var settings = null;
  var activeTabId = null;
  var activeTabUrl = '';
  var currentStatus = null;
  var lastManual = null;
  var lastManualEstText = '';

  function el(id) {
    return (typeof document !== 'undefined' && document.getElementById) ? document.getElementById(id) : null;
  }

  function setText(id, text) {
    var node = el(id);
    if (node) node.textContent = text;
  }

  function setNote(id, text) {
    var node = el(id);
    if (!node) return;
    node.textContent = text || '';
    node.hidden = !text;
  }

  function hasLastError() {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) return true;
    } catch (e) { /* ignore */ }
    return false;
  }

  function savePatch(patch, cb) {
    if (!A || !A.Storage) { if (cb) cb(); return; }
    if (typeof A.Storage.updateSettings === 'function') {
      A.Storage.updateSettings(patch, function (merged) {
        settings = merged || settings || {};
        applySettingsToUI();
        if (cb) cb();
      });
      return;
    }
    var next = {};
    var k;
    if (settings) { for (k in settings) next[k] = settings[k]; }
    for (k in patch) next[k] = patch[k];
    settings = next;
    A.Storage.saveSettings(next, function () {
      applySettingsToUI();
      if (cb) cb();
    });
  }

  function sendTabMessage(tabId, msg, cb) {
    if (tabId === null || tabId === undefined || typeof chrome === 'undefined' ||
        !chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') {
      cb(null, true);
      return;
    }
    var done = false;
    function finish(r, failed) {
      if (done) return;
      done = true;
      cb(r, !!failed);
    }
    try {
      var ret = chrome.tabs.sendMessage(tabId, msg, function (r) {
        finish(r, hasLastError() || !r);
      });
      if (ret && typeof ret.then === 'function') {
        ret.then(function (r) { finish(r, !r); }, function () { finish(null, true); });
      }
    } catch (e) { finish(null, true); }
  }

  function queryActiveTab(cb) {
    if (typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.query !== 'function') {
      cb(null);
      return;
    }
    var done = false;
    function finish(tab) { if (!done) { done = true; cb(tab || null); } }
    try {
      var ret = chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        finish(tabs && tabs.length ? tabs[0] : null);
      });
      if (ret && typeof ret.then === 'function') {
        ret.then(function (tabs) { finish(tabs && tabs.length ? tabs[0] : null); }, function () { finish(null); });
      }
    } catch (e) { finish(null); }
  }

  function urlEntryFor(url) {
    if (A && A.Platforms && typeof A.Platforms.detectFromUrl === 'function') {
      return A.Platforms.detectFromUrl(url || '');
    }
    return null;
  }

  function isInjectableFor(url) {
    if (A && A.Platforms && typeof A.Platforms.isInjectableUrl === 'function') {
      return A.Platforms.isInjectableUrl(url || '');
    }
    return false;
  }

  function labelForPlatform(id, fallbackName) {
    if (fallbackName) return fallbackName;
    if (A && A.Platforms && typeof A.Platforms.getLabel === 'function') {
      return A.Platforms.getLabel(id);
    }
    return id || null;
  }

  function applyTheme() {
    if (typeof document === 'undefined' || !document.body) return;
    if (settings && settings.theme === 'light') document.body.classList.add('light');
    else document.body.classList.remove('light');
  }

  function applySettingsToUI() {
    applyTheme();
    var enabled = !settings || settings.enabled !== false;
    var masterToggle = el('masterToggle');
    if (masterToggle) masterToggle.checked = enabled;

    var card = el('master-card');
    if (card) card.classList.toggle('ats-off', !enabled);
    setText('master-label', enabled ? 'Extension ON' : 'Extension OFF');
    setText('master-sub', enabled
      ? 'Enabled and ready - prompts only change with your approval'
      : 'Master switch OFF - page scripts and toolbar icon are OFF; manual tools below still work');

    var mode = (settings && settings.mode) || 'auto';
    var map = [['mode-auto', 'auto'], ['mode-manual', 'manual'], ['mode-both', 'both']];
    map.forEach(function (pair) {
      var btn = el(pair[0]);
      if (!btn) return;
      btn.classList.toggle('ats-mode-active', mode === pair[1]);
      if (typeof btn.setAttribute === 'function') btn.setAttribute('aria-pressed', mode === pair[1] ? 'true' : 'false');
    });

    var autoT = el('autoSuggestToggle');
    if (autoT) autoT.checked = !settings || settings.autoSuggest !== false;
    var storeT = el('storePromptsToggle');
    if (storeT) storeT.checked = !!(settings && settings.storePrompts === true);
    var compressT = el('compressLogsToggle');
    if (compressT) compressT.checked = !!(settings && settings.compressLogs === true);

    var optimizeBtn = el('manual-optimize-btn');
    if (optimizeBtn) optimizeBtn.disabled = !enabled;
    // Local paste -> optimize -> copy and explicit-click read-only page scan
    // remain usable even while the page-connected master switch is OFF.
    var scanBtn = el('scan-page-btn');
    if (scanBtn) scanBtn.disabled = false;
    var runBtn = el('manual-run-btn');
    if (runBtn) runBtn.disabled = false;
  }

  function modeLabel(m) {
    if (m === 'manual') return 'Manual';
    if (m === 'both') return 'Both';
    return 'Automatic';
  }

  function setPill(text, cls) {
    var p = el('integration-pill');
    if (!p) return;
    p.textContent = text;
    p.className = 'ats-pill ' + cls;
  }

  function renderStatus(st) {
    currentStatus = st || {};
    var enabled = st.enabled !== false;

    if (!enabled) {
      setText('platform-display', st.platformName || 'Paused (master switch OFF)');
      setPill('OFF', 'ats-pill-idle');
      setText('integration-status', 'Disabled by master switch');
      setText('auto-status', 'Off (extension disabled)');
      setText('editor-status', 'Monitoring paused while OFF');
      setNote('status-note', 'Turn ON to enable editor detection, automatic suggestions and toolbar ON status. Manual copy-and-optimize and read-only page scan below still work while OFF.');
      updateEstimates('', st.platform || null, 'Extension is OFF - turn ON to estimate page prompt tokens.');
      return;
    }

    if (!st.injectable) {
      var pName = st.platformName || (st.platform ? labelForPlatform(st.platform) : null);
      setText('platform-display', pName ? (pName + ' (this URL: manual only)') : 'Unsupported website');
      setPill('Manual only', 'ats-pill-idle');
      setText('integration-status', pName
        ? 'Not auto-injected on this URL - manual fallback below'
        : 'Site not integrated - manual copy-and-optimize below');
      setText('auto-status', 'Not active on this site (use manual tools below)');
      setText('editor-status', 'Page prompt box not connected');
      setNote('status-note', 'Only the listed AI chat domains are auto-integrated. On other pages you can still use Read from page (read-only, generic) or paste text manually.');
      updateEstimates('', null, 'Use Manual copy-and-optimize below on this website.');
      return;
    }

    // Supported auto-injected host.
    if (st.reachable === false) {
      setText('platform-display', st.platformName || labelForPlatform(st.platform) || 'Supported site');
      setPill('Not connected', 'ats-pill-err');
      setText('integration-status', 'Content script not responding on this tab');
      setText('auto-status', 'Cannot confirm auto status until content script responds');
      setText('editor-status', 'Unknown - content script unreachable');
      setNote('status-note', 'Reload this AI tab after installing or updating the extension so its content script attaches. Manual copy-and-optimize below still works.');
      updateEstimates('', st.platform || null, 'Prompt cannot be read while content script is disconnected. Use manual box below.');
      return;
    }

    if (st.lastError || st.state === 'error') {
      setText('platform-display', st.platformName || labelForPlatform(st.platform) || 'Supported site');
      setPill('Error', 'ats-pill-err');
      setText('integration-status', 'Integration error reported by adapter');
      setText('auto-status', 'Suggestions paused on error');
      setText('editor-status', st.inputFound ? 'Editor present but errored' : 'Editor error');
      setNote('status-note', st.reason || st.lastError || 'Use manual copy-and-optimize below safely.');
      return;
    }

    setText('platform-display', st.platformName || labelForPlatform(st.platform) || 'Supported site');

    if (st.inputFound) {
      if (st.fallbackUsed || st.integrationStatus === 'fallback-generic') {
        setPill('Fallback', 'ats-pill-warn');
        setText('integration-status', 'Generic prompt-box fallback (partial, not full site integration)');
      } else if (st.confidence === 'high' || st.detectionMethod === 'selector+heuristics') {
        setPill('Full adapter', 'ats-pill-on');
        setText('integration-status', 'Dedicated adapter - prompt editor matched');
      } else {
        setPill('Adapter ready', 'ats-pill-on');
        setText('integration-status', 'Adapter heuristic match - prompt editor found');
      }
      var et = st.editorType === 'contenteditable' ? 'Rich editor (contenteditable)' : (st.editorType === 'textarea' ? 'Textarea' : 'Editor found');
      setText('editor-status', et + (st.confidence && st.confidence !== 'none' ? ' (' + st.confidence + ' confidence)' : ''));
    } else {
      setPill('Editor not found', 'ats-pill-warn');
      setText('integration-status', 'Enabled, but prompt box not detected on this view');
      setText('editor-status', 'Open or focus a chat input box');
    }

    if (st.autoActive) {
      setText('auto-status', 'Active - suggests after ' + (st.autoDebounceMs || 600) + 'ms in ' + modeLabel(st.mode) + ' mode (click Apply)');
    } else {
      var why = st.mode === 'manual' ? 'mode is Manual' : (st.autoSuggest === false ? 'auto suggestions switched off' : 'manual mode');
      setText('auto-status', 'Paused (' + why + ') - click Optimize current prompt');
    }
    setNote('status-note', st.inputFound ? '' : 'Prompt editor is detected dynamically. If you just opened a chat, give it a moment; manual tools below always work.');
  }

  function updateEstimates(prompt, platformId, statusText) {
    var origEl = el('origTokenEstimate');
    var optEl = el('optTokenEstimate');
    var savEl = el('estSavings');
    var pair = null;

    if (prompt && typeof prompt === 'string' && prompt.trim()) {
      var optimized = prompt;
      try {
        if (A && A.PromptOptimizer && typeof A.PromptOptimizer.optimizeWithValidation === 'function') {
          var res = A.PromptOptimizer.optimizeWithValidation(prompt, {
            platform: platformId || null,
            compressLogs: !!(settings && settings.compressLogs === true)
          });
          if (res && res.changed && res.text) optimized = res.text;
        }
      } catch (e) { optimized = prompt; }
      if (A && A.TokenEstimator) pair = A.TokenEstimator.estimatePair(prompt, optimized, platformId || 'base');
      if (origEl) origEl.textContent = pair ? String(pair.originalTokens) : '--';
      if (optEl) optEl.textContent = pair ? String(pair.optimizedTokens) : '--';
      if (savEl) savEl.textContent = pair ? (pair.savedTokens + ' (' + pair.savedPercent + '%)') : '--';
      setText('prompt-status', statusText || ('Detected prompt in input box (' + prompt.length + ' chars). Nothing applied until you click.'));
    } else {
      if (origEl) origEl.textContent = '--';
      if (optEl) optEl.textContent = '--';
      if (savEl) savEl.textContent = '--';
      setText('prompt-status', statusText || (platformId
        ? 'No prompt detected in the input box yet.'
        : 'Open a supported AI site or paste text in Manual copy-and-optimize below.'));
    }
  }

  // Refresh popup status from active tab + settings.
  function refreshTabStatus() {
    var enabled = !settings || settings.enabled !== false;
    queryActiveTab(function (tab) {
      activeTabId = tab && typeof tab.id === 'number' ? tab.id : null;
      activeTabUrl = tab && tab.url ? String(tab.url) : '';
      var urlEntry = urlEntryFor(activeTabUrl);
      var injectable = isInjectableFor(activeTabUrl);
      var platformId = urlEntry ? urlEntry.id : null;
      var platformName = urlEntry ? urlEntry.name : null;

      if (!enabled) {
        renderStatus({ enabled: false, platform: platformId, platformName: platformName, injectable: injectable });
        return;
      }

      if (!injectable || activeTabId === null) {
        renderStatus({
          enabled: true, injectable: false, reachable: false, inputFound: false,
          platform: platformId, platformName: platformName,
          mode: (settings && settings.mode) || 'auto',
          autoSuggest: !settings || settings.autoSuggest !== false
        });
        return;
      }

      sendTabMessage(activeTabId, { type: 'ats.getStatus' }, function (resp, failed) {
        if (failed || !resp) {
          renderStatus({
            enabled: true, injectable: true, reachable: false, inputFound: false,
            platform: platformId, platformName: platformName,
            mode: (settings && settings.mode) || 'auto',
            autoSuggest: !settings || settings.autoSuggest !== false
          });
          return;
        }
        var st = {};
        var k;
        for (k in resp) st[k] = resp[k];
        st.enabled = true;
        st.injectable = true;
        st.reachable = true;
        if (!st.platform && platformId) { st.platform = platformId; st.platformName = platformName; }
        renderStatus(st);
        sendTabMessage(activeTabId, { type: 'getCurrentPrompt' }, function (r2, f2) {
          var prompt = (!f2 && r2 && typeof r2.prompt === 'string') ? r2.prompt : '';
          updateEstimates(prompt, st.platform || platformId);
        });
      });
    });
  }

  // Self-contained, READ-ONLY generic page scanner. Passed by reference to
  // chrome.scripting.executeScript({ func: scanPagePrompt }) on explicit click.
  // Must NEVER reference outer variables (runs serialized in page context).
  function scanPagePrompt() {
    function ga(elm, n) {
      try { return elm.getAttribute(n) || ''; } catch (e) { return ''; }
    }
    function vis(elm) {
      try {
        if (elm.isConnected === false) return false;
        if (ga(elm, 'aria-hidden') === 'true') return false;
        if (elm.offsetParent === null) {
          var cr = typeof elm.getClientRects === 'function' ? elm.getClientRects() : [];
          if (!cr || !cr.length) return false;
        }
        return true;
      } catch (e) { return true; }
    }
    function isCE(elm) {
      if (!elm || elm.tagName === 'INPUT' || elm.tagName === 'TEXTAREA') return false;
      if (elm.isContentEditable === true) return true;
      var ce = null;
      try { ce = elm.getAttribute('contenteditable'); } catch (e) { ce = null; }
      if (ce === null || ce === undefined) return false;
      ce = String(ce).toLowerCase();
      return ce === 'true' || ce === '' || ce === 'plaintext-only';
    }
    function txt(elm) {
      if (elm.tagName === 'TEXTAREA') return typeof elm.value === 'string' ? elm.value : '';
      var t = (typeof elm.innerText === 'string' && elm.innerText.length) ? elm.innerText : (elm.textContent || '');
      return String(t).replace(/\u00a0/g, ' ').replace(/\r\n/g, '\n');
    }
    function sc(elm) {
      var tag = String(elm.tagName || '').toUpperCase();
      if (tag !== 'TEXTAREA' && !isCE(elm)) return -9999;
      var typ = ga(elm, 'type').toLowerCase();
      if (typ === 'password' || typ === 'email' || typ === 'search' || typ === 'hidden') return -9999;
      var ro = false;
      try { ro = elm.getAttribute('readonly') !== null; } catch (eRo) { ro = false; }
      if (elm.disabled || elm.readOnly || ro) return -9999;
      if (!vis(elm)) return -9999;
      var l = (ga(elm, 'placeholder') + ' ' + ga(elm, 'data-placeholder') + ' ' + ga(elm, 'aria-label')).replace(/\s+/g, ' ').trim();
      if (/\b(password|email|username|verification code|web address|phone number)\b/i.test(l)) return -9999;
      if (/^\s*search\b/i.test(l) || /\b(chat title|rename|filter)\b/i.test(l)) return -9999;
      try {
        if (typeof elm.closest === 'function') {
          if (elm.closest('[role="search"]')) return -9999;
          var f = elm.closest('form');
          if (f && typeof f.querySelector === 'function' && f.querySelector('input[type="password"]')) return -9999;
        }
      } catch (e) { /* ignore */ }
      var s = 0;
      if (/\b(ask anything|ask a question|ask a follow[- ]?up|message|enter a prompt|prompt|type a message)\b/i.test(l)) s += 70;
      if (ga(elm, 'role') === 'textbox') s += 25;
      if (tag === 'TEXTAREA') s += 15;
      if (isCE(elm)) s += 20;
      var cls = String(elm.className || '') + ' ' + ga(elm, 'id');
      if (/composer|prompt|chat-input|prosemirror|ql-editor/i.test(cls)) s += 25;
      return s;
    }

    var all = [];
    var sels = ['textarea', '[contenteditable]'];
    for (var i = 0; i < sels.length; i++) {
      var nodes = [];
      try { nodes = document.querySelectorAll(sels[i]) || []; } catch (e) { nodes = []; }
      for (var j = 0; j < nodes.length; j++) {
        if (all.indexOf(nodes[j]) === -1) all.push(nodes[j]);
      }
    }
    var best = null, bestScore = 0;
    for (var k = 0; k < all.length; k++) {
      var s = sc(all[k]);
      if (s > bestScore) { bestScore = s; best = all[k]; }
    }
    if (!best || bestScore < 60) {
      return {
        found: false, text: '', confidence: 'none',
        reason: 'No high-confidence prompt box found by generic detection (unrelated/search inputs are intentionally skipped).'
      };
    }
    return {
      found: true,
      text: txt(best),
      confidence: bestScore >= 95 ? 'medium' : 'low',
      reason: 'Generic read-only match only - NOT a verified platform integration. Review text carefully.'
    };
  }

  function readPageGenerically(cb) {
    if (activeTabId === null || typeof chrome === 'undefined' || !chrome.scripting ||
        typeof chrome.scripting.executeScript !== 'function') {
      cb(null, 'Generic page reading is unavailable here. Paste your text manually below.');
      return;
    }
    var done = false;
    function finish(res, note) { if (!done) { done = true; cb(res, note); } }
    try {
      var ret = chrome.scripting.executeScript({
        target: { tabId: activeTabId },
        func: scanPagePrompt
      }, function (results) {
        if (hasLastError()) {
          finish(null, 'Browser did not allow reading this page (restricted page or permission). Paste your prompt manually.');
          return;
        }
        var r = results && results[0] && results[0].result;
        finish(r || null, r ? null : 'No response from generic page scan. Paste text manually.');
      });
      if (ret && typeof ret.then === 'function') {
        ret.then(function (results) {
          var r = results && results[0] && results[0].result;
          finish(r || null, r ? null : 'No response from generic page scan.');
        }, function () {
          finish(null, 'Page read failed or permission denied. Paste your prompt manually.');
        });
      }
    } catch (e) {
      finish(null, 'Page read failed. Paste your prompt manually below.');
    }
  }

  function manualOptimizerOptions(pid) {
    return {
      platform: pid && pid !== 'manual' ? pid : null,
      compressLogs: !!(settings && settings.compressLogs === true)
    };
  }

  function renderManualExplanation(text, res) {
    var box = el('manual-explanation');
    if (!box) return;
    var html = '';
    try {
      if (A && A.PromptOptimizer && typeof A.PromptOptimizer.buildExplanationHtml === 'function') {
        var st = currentStatus || {};
        var pid = st.platform || null;
        html = A.PromptOptimizer.buildExplanationHtml(text, res || { text: text, changed: false, reason: 'no-change' }, manualOptimizerOptions(pid));
      }
    } catch (e) { html = ''; }
    box.innerHTML = html;
  }

  function runLocalManualOptimize() {
    var ta = el('manual-input');
    var out = el('manual-output');
    var text = ta ? String(ta.value || '') : '';
    if (!text.trim()) {
      setText('manual-est', 'Type or paste text above first (or click Read from page).');
      renderManualExplanation('', { text: '', changed: false, reason: 'no-change' });
      lastManual = null;
      return false;
    }
    var st = currentStatus || {};
    var pid = st.platform || 'manual';
    var res = null;
    try {
      if (A && A.PromptOptimizer) res = A.PromptOptimizer.optimizeWithValidation(text, manualOptimizerOptions(pid));
    } catch (e) { res = null; }
    var opt = (res && res.changed && res.text) ? res.text : text;
    if (out) { out.value = opt; out.textContent = opt; }

    var pair = (A && A.TokenEstimator) ? A.TokenEstimator.estimatePair(text, opt, pid === 'manual' ? null : pid) : { originalTokens: 0, optimizedTokens: 0, savedTokens: 0, savedPercent: 0 };
    lastManualEstText = 'Original ~' + pair.originalTokens + ' | Optimized ~' + pair.optimizedTokens +
      ' | Estimated saved ~' + pair.savedTokens + ' (' + pair.savedPercent + '%). Approximate offline estimate.';
    lastManual = {
      original: text,
      optimized: opt,
      candidate: opt,
      result: res,
      changed: opt !== text,
      platform: pid,
      accepted: false,
      rejected: false,
      recorded: false
    };
    renderManualExplanation(text, res || { text: opt, changed: opt !== text, reason: opt !== text ? 'ok' : 'no-change' });
    var suffix = (opt !== text) ? ' Review the explanation below, then Accept / Reject / Restore or click Copy result to copy it.' : ' No safe reduction found - original text kept. You can still copy it.';
    setText('manual-est', lastManualEstText + suffix);
    return true;
  }

  function onManualAcceptClick() {
    if (!lastManual) {
      setText('manual-est', 'Run "Optimize text" first - there is no candidate to accept yet.');
      return;
    }
    lastManual.accepted = true;
    lastManual.rejected = false;
    lastManual.changed = lastManual.candidate !== lastManual.original;
    var out = el('manual-output');
    if (out) { out.value = lastManual.candidate; out.textContent = lastManual.candidate; }
    setText('manual-est', lastManualEstText + ' | Accepted - click Copy result to copy it (stats recorded once on Copy result). Nothing on the page was changed.');
  }

  function onManualRejectClick() {
    if (!lastManual) {
      setText('manual-est', 'Run "Optimize text" first - there is nothing to reject yet.');
      return;
    }
    lastManual.accepted = false;
    lastManual.rejected = true;
    lastManual.changed = false;
    var out = el('manual-output');
    if (out) { out.value = lastManual.original; out.textContent = lastManual.original; }
    setText('manual-est', lastManualEstText + ' | Rejected - original text restored in the result box. No optimization event will be recorded.');
  }

  function onManualRestoreClick() {
    if (!lastManual) {
      var taOnly = el('manual-input');
      if (taOnly && taOnly.value) {
        var outOnly = el('manual-output');
        if (outOnly) { outOnly.value = taOnly.value; outOnly.textContent = taOnly.value; }
      }
      setText('manual-est', 'Original text restored in the result box. Run "Optimize text" to optimize again.');
      return;
    }
    lastManual.accepted = false;
    lastManual.rejected = true;
    lastManual.changed = false;
    var ta = el('manual-input');
    if (ta) ta.value = lastManual.original;
    var out = el('manual-output');
    if (out) { out.value = lastManual.original; out.textContent = lastManual.original; }
    renderManualExplanation(lastManual.original, { text: lastManual.original, changed: false, reason: 'no-change' });
    setText('manual-est', lastManualEstText + ' | Original restored. No optimization event recorded.');
  }

  function onCopyManualOriginalClick() {
    var ta = el('manual-input');
    var text = lastManual ? lastManual.original : (ta ? String(ta.value || '') : '');
    if (!text) {
      setText('manual-est', 'There is no original prompt text to copy yet.');
      return;
    }
    copyTextToClipboard(text, function (ok) {
      var msg = ok ? 'Original text copied to clipboard (no optimization event recorded).'
                   : 'Clipboard blocked - select the original text and copy manually (Ctrl+C).';
      setText('manual-est', (lastManualEstText ? lastManualEstText + ' | ' : '') + msg);
    });
  }

  function onCopyManualOptimizedClick() {
    // Copy optimized candidate WITHOUT recording an event (explicit alternative to Copy result).
    var out = el('manual-output');
    var text = lastManual && lastManual.candidate ? lastManual.candidate : (out && out.value ? out.value : '');
    if (!text) {
      setText('manual-est', 'Nothing to copy yet - click "Optimize text" first.');
      return;
    }
    copyTextToClipboard(text, function (ok) {
      var msg = ok ? 'Optimized text copied (Copy result button records stats; this button does not).'
                   : 'Clipboard blocked - select the result text and copy manually (Ctrl+C).';
      setText('manual-est', (lastManualEstText ? lastManualEstText + ' | ' : '') + msg);
    });
  }

  function onManualOptimizeClick() {
    if (settings && settings.enabled === false) {
      setText('prompt-status', 'Extension is OFF. Turn ON the master switch to optimize prompts.');
      return;
    }
    setText('prompt-status', 'Optimizing current prompt...');
    var urlEntry = urlEntryFor(activeTabUrl);
    var injectable = isInjectableFor(activeTabUrl);

    if (injectable && activeTabId !== null) {
      sendTabMessage(activeTabId, { type: 'runManualOptimize' }, function (resp, failed) {
        if (!failed && resp && resp.ok) {
          if (el('origTokenEstimate')) el('origTokenEstimate').textContent = String(resp.originalTokens);
          if (el('optTokenEstimate')) el('optTokenEstimate').textContent = String(resp.optimizedTokens);
          if (el('estSavings')) el('estSavings').textContent = resp.savedTokens + ' (' + resp.savedPercent + '%)';
          setText('prompt-status', resp.changed
            ? 'Comparison opened on the page. Review it and click Approve to apply (or Reject to keep original).'
            : 'No safe reduction found. Comparison is shown on the page; original text is unchanged.');
          return;
        }

        // Content script did not complete manual flow - honest fallback to local copy-and-optimize.
        var reasonNote = '';
        if (resp && resp.reason === 'empty-prompt') reasonNote = 'The page input box is empty. Type a prompt on the page first or paste below.';
        else if (resp && resp.reason === 'disabled') reasonNote = 'Extension is OFF on this tab.';
        else if (resp && resp.reason === 'editor-not-found') reasonNote = 'Adapter could not safely confirm the prompt box on this page. ';

        readPageGenerically(function (scan) {
          if (scan && scan.found && scan.text) {
            var mi = el('manual-input');
            if (mi) mi.value = scan.text;
            runLocalManualOptimize();
            setText('prompt-status', (reasonNote || '') + 'Prompt was read generically (not full site integration) and optimized locally below. Click Copy result and paste it yourself.');
          } else {
            setText('prompt-status', reasonNote || (scan && scan.reason) || 'Could not detect the page prompt box. Paste your prompt in Manual copy-and-optimize below.');
          }
        });
      });
      return;
    }

    // Unsupported site: explicit user-click manual fallback (read-only generic scan -> local optimize -> user copies).
    void urlEntry;
    readPageGenerically(function (scan) {
      if (scan && scan.found && scan.text !== undefined) {
        var mi = el('manual-input');
        if (mi) mi.value = scan.text;
        runLocalManualOptimize();
        setText('prompt-status', 'Generic read-only match (not a dedicated integration). Result is in Manual copy-and-optimize below - review and click Copy result.');
      } else {
        setText('prompt-status', (scan && scan.reason) || 'Paste your prompt in Manual copy-and-optimize below to optimize it locally.');
      }
    });
  }

  function copyTextToClipboard(text, done) {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
        return;
      }
    } catch (e) { /* ignore */ }
    done(false);
  }

  function onCopyManualClick() {
    var out = el('manual-output');
    var text = out && out.value ? out.value : (lastManual ? lastManual.optimized : '');
    if (!text) {
      setText('manual-est', lastManualEstText ? lastManualEstText + ' | Click "Optimize text" first to produce a result.' : 'Nothing to copy yet - click "Optimize text" first.');
      return;
    }
    copyTextToClipboard(text, function (ok) {
      if (!ok) {
        setText('manual-est', lastManualEstText + ' | Clipboard blocked - select the result text and copy manually (Ctrl+C).');
        return;
      }
      if (lastManual && lastManual.changed && !lastManual.recorded &&
          text === lastManual.optimized && text !== lastManual.original &&
          A && A.Storage && typeof A.Storage.addEvent === 'function') {
        var pair = (A.TokenEstimator) ? A.TokenEstimator.estimatePair(lastManual.original, lastManual.optimized, lastManual.platform) : { originalTokens: 0, optimizedTokens: 0, savedTokens: 0, savedPercent: 0 };
        var ev = {
          id: 'evt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
          timestamp: Date.now(),
          platform: lastManual.platform || 'manual',
          mode: 'manual',
          originalTokens: pair.originalTokens,
          optimizedTokens: pair.optimizedTokens,
          savedTokens: pair.savedTokens,
          savedPercent: pair.savedPercent,
          manualFallback: true
        };
        if (settings && settings.storePrompts) {
          ev.originalText = lastManual.original;
          ev.optimizedText = lastManual.optimized;
        }
        lastManual.recorded = true;
        A.Storage.addEvent(ev);
      }
      setText('manual-est', lastManualEstText + ' | Copied to clipboard.');
    });
  }

  function openExtensionPage(page) {
    if (typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.create !== 'function') return;
    chrome.tabs.create({ url: chrome.runtime.getURL('src/pages/' + page) });
  }

  // ---------------- Update Center ----------------
  var updateUiState = null;

  function sendRuntimeMessage(msg, cb) {
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
      if (cb) cb(null);
      return;
    }
    try {
      chrome.runtime.sendMessage(msg, function (resp) {
        var err = (typeof chrome !== 'undefined' && chrome.runtime) ? chrome.runtime.lastError : null;
        if (err) { if (cb) cb(null, err); return; }
        if (cb) cb(resp || null, null);
      });
    } catch (e) {
      if (cb) cb(null, e);
    }
  }

  function getUpdateManager() { return (A && A.UpdateManager) ? A.UpdateManager : null; }

  function getInstalledVersion() {
    var U = getUpdateManager();
    if (U && typeof U.getInstalledVersion === 'function') return U.getInstalledVersion();
    try { return (chrome.runtime && chrome.runtime.getManifest) ? chrome.runtime.getManifest().version : '0.0.0'; } catch (e) { return '0.0.0'; }
  }

  function formatTime(ts) {
    var U = getUpdateManager();
    if (U && typeof U.formatTime === 'function') return U.formatTime(ts);
    if (!ts) return 'Never';
    try { return new Date(ts).toLocaleString(); } catch (e) { return String(ts); }
  }

  function setUpdatePill(text, cls) {
    var p = el('update-status-pill');
    if (!p) return;
    p.textContent = text;
    p.className = 'ats-pill ' + cls;
  }

  function renderUpdateState(state) {
    updateUiState = state || updateUiState || {};
    var s = updateUiState;
    var installed = s.installedVersion || getInstalledVersion();
    setText('update-installed', 'v' + installed);
    setText('update-latest', s.latestVersion ? ('v' + s.latestVersion) : 'Not checked yet');
    setText('update-last-checked', formatTime(s.lastCheckedAt));
    setText('update-release-notes', s.releaseNotes ? s.releaseNotes : 'No release notes loaded yet.');

    var status = s.status || 'unknown';
    var updateAvailable = !!(s.updateAvailable || (s.latestVersion && getUpdateManager() && getUpdateManager().isNewerVersion && getUpdateManager().isNewerVersion(s.latestVersion, installed)));
    if (status === 'Checking') {
      setUpdatePill('Checking', 'ats-pill-warn');
      setText('update-message', 'Checking the official GitHub Releases page for a newer version...');
    } else if (status === 'Offline') {
      setUpdatePill('Offline', 'ats-pill-warn');
      setText('update-message', s.lastError || 'No internet connection. The last known update status is shown.');
    } else if (status === 'Error') {
      setUpdatePill('Error', 'ats-pill-err');
      setText('update-message', s.lastError || 'Update check failed. You can try again or open the official GitHub release page.');
    } else if (status === 'Downloading') {
      setUpdatePill('Downloading', 'ats-pill-warn');
      setText('update-message', 'Downloading and verifying the official release ZIP (SHA-256)...');
    } else if (status === 'Download ready') {
      setUpdatePill('Download ready', 'ats-pill-on');
      setText('update-message', 'Verified ZIP downloaded. For manual/unpacked installs: extract it, replace your extension folder, then reload the extension from chrome://extensions or edge://extensions. The extension is not updated until the browser confirms the new version.');
    } else if (status === 'Installation required') {
      setUpdatePill('Install required', 'ats-pill-warn');
      setText('update-message', 'A browser/store update was detected or a verified package is ready. Browser/store installs: complete update in your browser. Unpacked installs: replace the folder and reload the extension. Version will change only after the browser loads the new version.');
    } else if (updateAvailable || status === 'Update available') {
      setUpdatePill('Update available', 'ats-pill-warn');
      setText('update-message', 'A new version is available (v' + s.latestVersion + '). Use Update Now for a safe update action, or Download Latest ZIP for manual unpacked installation.');
    } else if (status === 'Up to date') {
      setUpdatePill('Up to date', 'ats-pill-on');
      setText('update-message', 'You are on the latest known release.');
    } else {
      setUpdatePill('Not checked', 'ats-pill-idle');
      setText('update-message', 'Update status has not been checked yet. Click Check for Updates.');
    }
  }

  function refreshUpdateState(cb) {
    sendRuntimeMessage({ type: 'ats.update.getState' }, function (resp) {
      if (resp && resp.state) renderUpdateState(resp.state);
      else {
        renderUpdateState({ installedVersion: getInstalledVersion(), status: 'unknown', lastCheckedAt: null });
      }
      if (cb) cb(resp && resp.state ? resp.state : null);
    });
  }

  function checkForUpdates(force) {
    setUpdatePill('Checking', 'ats-pill-warn');
    setText('update-message', 'Checking the official GitHub Releases page for a newer version...');
    sendRuntimeMessage({ type: 'ats.update.check', force: !!force, source: 'popup' }, function (resp, err) {
      if (resp && resp.state) {
        renderUpdateState(resp.state);
        return;
      }
      if (resp && resp.error) {
        renderUpdateState({ installedVersion: getInstalledVersion(), status: 'Error', lastError: resp.error, lastCheckedAt: Date.now() });
        return;
      }
      if (err) {
        // Fallback: do a direct check from popup only when background is unavailable.
        directPopupUpdateCheck(force);
        return;
      }
      // Background responded without a state payload; show safe local state.
      renderUpdateState(Object.assign({}, updateUiState || {}, { installedVersion: getInstalledVersion(), status: 'unknown', lastError: 'Update status unavailable from background.' }));
    });
  }

  function directPopupUpdateCheck(force) {
    var U = getUpdateManager();
    if (!U) {
      renderUpdateState({ installedVersion: getInstalledVersion(), status: 'Error', lastError: 'Update manager unavailable in popup.', lastCheckedAt: Date.now() });
      return;
    }
    var cfg = U.getConfig ? U.getConfig() : {};
    if (!cfg.GITHUB_OWNER || cfg.GITHUB_OWNER === 'YOUR_GITHUB_USERNAME') {
      renderUpdateState({
        installedVersion: getInstalledVersion(),
        status: 'Error',
        lastError: 'GitHub owner is not configured. Set GITHUB_OWNER in src/core/updateManager.js to enable release checks.',
        lastCheckedAt: Date.now()
      });
      return;
    }
    U.checkForUpdates({ config: cfg, installedVersion: getInstalledVersion() }).then(function (result) {
      if (!result || !result.ok) {
        renderUpdateState({
          installedVersion: getInstalledVersion(),
          status: (result && result.status) || 'Error',
          lastError: (result && result.error) || 'Update check failed.',
          lastCheckedAt: Date.now()
        });
        return;
      }
      renderUpdateState({
        installedVersion: result.installedVersion,
        latestVersion: result.latestVersion,
        latestTag: result.latestTag,
        latestReleaseUrl: result.releaseUrl,
        latestAssetName: result.assetName,
        latestAssetUrl: result.assetUrl,
        latestChecksum: result.checksum || null,
        releaseNotes: result.releaseNotes || '',
        publishedAt: result.publishedAt || null,
        status: result.status,
        lastCheckedAt: result.checkedAt,
        lastSuccessfulCheckAt: result.checkedAt,
        updateAvailable: !!result.updateAvailable
      });
    }).catch(function (err) {
      renderUpdateState({ installedVersion: getInstalledVersion(), status: 'Error', lastError: String(err && err.message || err), lastCheckedAt: Date.now() });
    });
  }

  function openReleasePage() {
    sendRuntimeMessage({ type: 'ats.update.openRelease' }, function (resp) {
      if (resp && resp.ok) return;
      var U = getUpdateManager();
      var url = (updateUiState && updateUiState.latestReleaseUrl) || (U ? U.getLatestReleasePageUrl(U.getConfig()) : null);
      if (url && typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) chrome.tabs.create({ url: url });
    });
  }

  function downloadLatestZip() {
    var s = updateUiState || {};
    var U = getUpdateManager();
    if (!U) { setText('update-message', 'Update manager unavailable.'); return; }
    if (!s.latestAssetUrl || !s.latestVersion) {
      setText('update-message', 'No release asset known yet. Click Check for Updates first.');
      return;
    }
    if (!s.latestChecksum) {
      setText('update-message', 'Missing SHA-256 checksum for the latest release. Refusing to download an unverified package. Open the GitHub release page and verify manually.');
      return;
    }
    if (!U.isOfficialGitHubDownloadUrl(s.latestAssetUrl, U.getConfig())) {
      setText('update-message', 'Blocked download: asset URL is not from the configured official GitHub repository.');
      return;
    }

    renderUpdateState(Object.assign({}, s, { status: 'Downloading', lastError: null }));
    sendRuntimeMessage({ type: 'ats.update.setState', patch: { status: 'Downloading', lastError: null } }, function () {});

    U.downloadAndVerify({ config: U.getConfig(), assetUrl: s.latestAssetUrl, checksum: s.latestChecksum }).then(function (result) {
      var blob = new Blob([result.buffer], { type: 'application/zip' });
      var url = URL.createObjectURL(blob);
      var filename = 'AI-Token-Saver-v' + s.latestVersion + '.zip';
      function finishDownload(downloadId) {
        try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
        var patch = {
          status: 'Download ready',
          lastError: null,
          downloadVerifiedVersion: s.latestVersion,
          downloadFileId: downloadId || null,
          lastDownloadAt: Date.now()
        };
        sendRuntimeMessage({ type: 'ats.update.setState', patch: patch }, function (resp) {
          renderUpdateState((resp && resp.state) ? resp.state : Object.assign({}, updateUiState || {}, patch));
          setText('update-message', 'Verified ZIP downloaded (SHA-256 matched). For unpacked installs: extract the ZIP, replace your existing AI Token Saver extension folder with the extracted folder containing manifest.json, then open chrome://extensions or edge://extensions and click Reload. The installed version will change only after the browser loads the new version.');
        });
      }

      if (typeof chrome !== 'undefined' && chrome.downloads && typeof chrome.downloads.download === 'function') {
        chrome.downloads.download({ url: url, filename: filename, saveAs: true }, function (downloadId) {
          var err = chrome.runtime && chrome.runtime.lastError;
          if (err) {
            try { URL.revokeObjectURL(url); } catch (e2) { /* ignore */ }
            renderUpdateState(Object.assign({}, updateUiState || {}, { status: 'Error', lastError: 'Download failed: ' + err.message }));
            sendRuntimeMessage({ type: 'ats.update.setState', patch: { status: 'Error', lastError: 'Download failed: ' + err.message } });
            return;
          }
          finishDownload(downloadId);
        });
      } else {
        // Fallback: trigger anchor download in popup page.
        try {
          var a = document.createElement('a');
          a.href = url;
          a.download = filename;
          (document.body || document.documentElement).appendChild(a);
          a.click();
          a.remove();
          finishDownload(null);
        } catch (e) {
          try { URL.revokeObjectURL(url); } catch (e3) { /* ignore */ }
          renderUpdateState(Object.assign({}, updateUiState || {}, { status: 'Error', lastError: 'Download could not be started in this browser context.' }));
        }
      }
    }).catch(function (err) {
      var msg = String(err && err.message || err || 'Download failed.');
      renderUpdateState(Object.assign({}, updateUiState || {}, { status: /No internet|Failed to fetch|Network/i.test(msg) ? 'Offline' : 'Error', lastError: msg }));
      sendRuntimeMessage({ type: 'ats.update.setState', patch: { status: /No internet|Failed to fetch|Network/i.test(msg) ? 'Offline' : 'Error', lastError: msg } }, function () {});
    });
  }

  function onUpdateNowClick() {
    var s = updateUiState || {};
    var U = getUpdateManager();
    var installed = s.installedVersion || getInstalledVersion();
    var updateAvailable = !!(s.updateAvailable || (s.latestVersion && U && U.isNewerVersion && U.isNewerVersion(s.latestVersion, installed)));

    setText('update-message', 'Checking for an official browser/store update...');
    sendRuntimeMessage({ type: 'ats.update.browserCheck' }, function (resp) {
      if (resp && resp.ok && resp.status === 'update_available') {
        renderUpdateState(Object.assign({}, updateUiState || {}, { status: 'Installation required', lastError: null }));
        setText('update-message', 'The browser reported an official extension update is available. Complete the update in your browser\'s extension/update flow. The installed version will change only after the browser confirms it.');
        return;
      }
      if (resp && resp.ok && resp.status === 'throttled') {
        setText('update-message', 'Browser update check was throttled. Try again later, or use Download Latest ZIP for a manual unpacked install.');
        return;
      }

      // No browser/store update available (common for unpacked installs) or API unsupported.
      if (updateAvailable) {
        setText('update-message', 'No browser/store update was applied. For unpacked/manual installs, click Download Latest ZIP to get the verified package, then replace the extension folder and reload it in chrome://extensions or edge://extensions. Do not claim the update is installed until the browser shows v' + s.latestVersion + '.');
        // Keep status as update available unless download starts.
        if ((updateUiState || {}).status !== 'Download ready') {
          renderUpdateState(Object.assign({}, updateUiState || {}, { status: 'Update available' }));
        }
        return;
      }

      // Not known to be outdated; run a fresh release check.
      checkForUpdates(true);
    });
  }

  function bindClick(id, fn) {
    var node = el(id);
    if (node) node.addEventListener('click', fn);
  }

  function init() {
    if (typeof document === 'undefined') return;

    if (A && A.Storage && typeof A.Storage.getSettings === 'function') {
      A.Storage.getSettings(function (s) {
        settings = s || {};
        applySettingsToUI();
        refreshTabStatus();
      });
      if (typeof A.Storage.onChange === 'function') {
        A.Storage.onChange(function (changes, areaName) {
          if (areaName && areaName !== 'local') return;
          if (changes && changes['ats.update'] && changes['ats.update'].newValue) {
            renderUpdateState(changes['ats.update'].newValue);
          }
          if (changes && (changes['ats.settings'] || changes === undefined)) {
            A.Storage.getSettings(function (fresh) {
              var prevEnabled = settings ? settings.enabled !== false : true;
              settings = fresh || {};
              applySettingsToUI();
              var nowEnabled = settings.enabled !== false;
              if (prevEnabled !== nowEnabled || (changes && changes['ats.settings'])) {
                refreshTabStatus();
              } else {
                renderStatus(currentStatus || { enabled: nowEnabled, injectable: false });
              }
            });
          }
          if (!changes || (!changes['ats.settings'] && !changes['ats.update'])) {
            // no-op
          }
        });
      }
    } else {
      applySettingsToUI();
      refreshTabStatus();
    }

    bindClick('mode-auto', function () { savePatch({ mode: 'auto' }); });
    bindClick('mode-manual', function () { savePatch({ mode: 'manual' }); });
    bindClick('mode-both', function () { savePatch({ mode: 'both' }); });

    var master = el('masterToggle');
    if (master) {
      master.addEventListener('change', function () {
        var on = !!master.checked;
        savePatch({ enabled: on }, function () {
          refreshTabStatus();
        });
      });
    }

    var autoT = el('autoSuggestToggle');
    if (autoT) autoT.addEventListener('change', function () {
      savePatch({ autoSuggest: !!autoT.checked }, function () { refreshTabStatus(); });
    });

    var storeT = el('storePromptsToggle');
    if (storeT) storeT.addEventListener('change', function () {
      savePatch({ storePrompts: !!storeT.checked });
    });

    var compressT = el('compressLogsToggle');
    if (compressT) compressT.addEventListener('change', function () {
      savePatch({ compressLogs: !!compressT.checked });
    });

    bindClick('theme-btn', function () {
      var nextTheme = (settings && settings.theme === 'light') ? 'dark' : 'light';
      savePatch({ theme: nextTheme });
    });

    bindClick('manual-optimize-btn', onManualOptimizeClick);
    bindClick('manual-run-btn', function () {
      runLocalManualOptimize();
    });
    bindClick('manual-copy-btn', onCopyManualClick);
    bindClick('manual-accept-btn', onManualAcceptClick);
    bindClick('manual-reject-btn', onManualRejectClick);
    bindClick('manual-restore-btn', onManualRestoreClick);
    bindClick('manual-copy-original-btn', onCopyManualOriginalClick);
    bindClick('manual-copy-optimized-btn', onCopyManualOptimizedClick);
    bindClick('scan-page-btn', function () {
      setText('manual-est', 'Scanning page read-only for a prompt box...');
      readPageGenerically(function (scan, errNote) {
        if (scan && scan.found) {
          var mi = el('manual-input');
          if (mi) mi.value = scan.text;
          runLocalManualOptimize();
          setText('manual-est', lastManualEstText + ' | ' + scan.reason);
        } else {
          setText('manual-est', (scan && scan.reason) || errNote || 'No prompt box found. Paste your prompt manually.');
        }
      });
    });

    bindClick('open-dashboard', function () { openExtensionPage('dashboard.html'); });
    bindClick('open-compare', function () { openExtensionPage('compare.html'); });
    bindClick('open-settings', function () { openExtensionPage('settings.html'); });

    bindClick('update-check-btn', function () { checkForUpdates(true); });
    bindClick('update-now-btn', function () { onUpdateNowClick(); });
    bindClick('update-download-btn', function () { downloadLatestZip(); });
    bindClick('update-release-btn', function () { openReleasePage(); });

    renderUpdateState({ installedVersion: getInstalledVersion(), status: 'Checking', lastCheckedAt: null });
    refreshUpdateState(function () {
      // Check on popup open (rate-limited by background).
      checkForUpdates(false);
    });
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }

  if (typeof globalThis !== 'undefined') {
    globalThis.__ATS_POPUP_TEST__ = { scanPagePrompt: scanPagePrompt };
  }
})();
