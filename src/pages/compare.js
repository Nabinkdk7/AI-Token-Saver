/**
 * compare.js
 * Optimization comparison interface: runs local optimization and
 * validation, displays both versions, token estimates and a transparent
 * explanation, plus local behavior checks, a controlled same-model /
 * same-settings test protocol, and optional pasted-response comparison.
 *
 * Nothing runs on an AI model automatically, nothing is recorded unless the
 * user explicitly clicks "Record optimization event", and prompt/response
 * text never leaves this page.
 *
 * Classic script - no modules.
 */
(function () {
  'use strict';

  var lastOriginal = '';
  var lastOptimized = '';
  var lastResult = null;
  var lastProtocolText = '';
  var candidateRejected = false;
  var pageSettings = null;

  function $(id) {
    return (typeof document !== 'undefined' && document.getElementById) ? document.getElementById(id) : null;
  }

  function setFeedback(text) {
    var node = $('cmp-feedback');
    if (node) node.textContent = text;
  }

  function escapeHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function selectedPlatform() {
    var sel = $('cmp-platform');
    var v = sel ? String(sel.value || 'generic') : 'generic';
    return v === 'generic' || !v ? null : v;
  }

  function optimizerOptions() {
    return {
      platform: selectedPlatform(),
      compressLogs: !!(pageSettings && pageSettings.compressLogs === true)
    };
  }

  function applyThemeFromSettings(s) {
    if (typeof document === 'undefined' || !document.body) return;
    if (s && s.theme === 'light') document.body.classList.add('light');
    else document.body.classList.remove('light');
  }

  function runComparison() {
    var ta = $('cmp-input');
    var origOut = $('cmp-original-out');
    var optOut = $('cmp-optimized-out');
    var results = $('cmp-results');
    var explBox = $('cmp-explanation');
    var text = ta ? (ta.value || '') : '';
    lastOriginal = text;
    if (origOut) origOut.textContent = text;

    if (!text.trim()) {
      if (optOut) optOut.textContent = '';
      if (results) results.textContent = 'Enter a prompt to optimize.';
      if (explBox) explBox.innerHTML = '<p class="cmp-note">Enter a prompt to see what changed and why.</p>';
      lastResult = null;
      lastOptimized = '';
      setFeedback('');
      return;
    }

    var opts = optimizerOptions();
    var res = AI.PromptOptimizer.optimizeWithValidation(text, opts);
    lastResult = res;
    lastOptimized = res.changed ? res.text : text;
    if (optOut) optOut.textContent = lastOptimized;

    var pid = selectedPlatform();
    var pair = (res.stats && typeof res.stats.originalTokens === 'number')
      ? res.stats
      : AI.TokenEstimator.estimatePair(text, lastOptimized, pid);
    var html = '';
    html += '<div>Original tokens: ' + pair.originalTokens + '</div>';
    html += '<div>Optimized tokens: ' + pair.optimizedTokens + '</div>';
    html += '<div>Estimated saved tokens: ' + pair.savedTokens + '</div>';
    html += '<div>Estimated reduction: ' + pair.savedPercent + '%</div>';
    html += '<div>Estimator: ' + escapeHtml(pair.label || 'Offline estimate') + ' (' + escapeHtml(pid || 'generic') + ' profile, method: ' + escapeHtml(pair.method || 'offline-heuristic') + ')</div>';
    if (res.changed) {
      html += '<div>Validation: ' + (res.validation && res.validation.valid ? 'passed local safety validation' : 'not run') + '</div>';
    } else {
      html += '<div>No safe optimization applied - original text preserved';
      if (res.reason === 'validation-failed') html += ' (candidate rejected by safety validation)';
      else if (res.reason === 'no-token-savings') html += ' (offline estimate showed no token saving)';
      html += '.</div>';
      if (res.validation && res.validation.issues && res.validation.issues.length) {
        html += '<div>Notes: ' + escapeHtml(res.validation.issues.join('; ')) + '</div>';
      }
    }
    html += '<div style="color:#8b9bb8;font-size:12px;margin-top:6px;">Approximate offline estimates (heuristic local estimator, not exact model tokenizer counts or billing figures).</div>';
    if (results) results.innerHTML = html;

    if (explBox && AI.PromptOptimizer && typeof AI.PromptOptimizer.buildExplanationHtml === 'function') {
      explBox.innerHTML = AI.PromptOptimizer.buildExplanationHtml(text, res, opts);
    }

    // Keep behavior check panel in sync (clears stale results from prior prompt).
    var localBox = $('cmp-behavior-local');
    if (localBox) localBox.innerHTML = '<p class="cmp-note">Prompt updated - click "Run local checks &amp; build test protocol" to run behavior checks for these versions.</p>';
    var protoBox = $('cmp-behavior-protocol');
    if (protoBox) protoBox.textContent = 'Click "Run local checks & build test protocol" to generate a protocol for the current versions.';
    lastProtocolText = '';
    candidateRejected = false;
    setFeedback('Optimization complete. Nothing applied or recorded automatically.');
  }

  function acceptOptimized() {
    if (!lastResult) {
      setFeedback('Run "Optimize & Compare" first.');
      return;
    }
    candidateRejected = false;
    var ta = $('cmp-input');
    if (ta) ta.value = lastOptimized;
    var optOut = $('cmp-optimized-out');
    if (optOut) optOut.textContent = lastOptimized;
    setFeedback('Accepted optimized text into the input box. No event recorded and nothing sent; click "Restore original" to bring back the original prompt, or "Record optimization event" to log aggregate stats.');
  }

  function rejectOptimized() {
    if (!lastOriginal && !$('cmp-input')) return;
    candidateRejected = true;
    var ta = $('cmp-input');
    if (ta) ta.value = lastOriginal;
    var optOut = $('cmp-optimized-out');
    if (optOut) optOut.textContent = lastOriginal;
    setFeedback('Candidate rejected - original prompt kept unchanged. No event recorded.');
  }

  function restoreOriginal() {
    candidateRejected = true;
    var ta = $('cmp-input');
    if (ta) ta.value = lastOriginal;
    var optOut = $('cmp-optimized-out');
    if (optOut) optOut.textContent = lastOriginal;
    var results = $('cmp-results');
    if (results) results.textContent = 'Original text restored. Approximate offline estimates hidden until next run.';
    setFeedback('Original text restored into the input box. No event recorded.');
  }

  function recordEvent() {
    if (candidateRejected) {
      setFeedback('Candidate was rejected or original was restored - no optimization event recorded. Re-run Optimize & Compare to record a fresh result.');
      return;
    }
    if (!lastOriginal.trim() || !lastResult || !lastResult.changed || lastOptimized === lastOriginal) {
      setFeedback('Nothing new to record (run an optimization that produces changes and differs from original first).');
      return;
    }
    if (AI.Storage && typeof AI.Storage.addEvent === 'function') {
      AI.Storage.getSettings(function (s) {
        var pair = AI.TokenEstimator.estimatePair(lastOriginal, lastOptimized, selectedPlatform());
        var ev = {
          id: 'evt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
          timestamp: Date.now(),
          platform: 'compare',
          mode: 'manual',
          originalTokens: pair.originalTokens,
          optimizedTokens: pair.optimizedTokens,
          savedTokens: pair.savedTokens,
          savedPercent: pair.savedPercent
        };
        if (s && s.storePrompts === true) {
          ev.originalText = lastOriginal;
          ev.optimizedText = lastOptimized;
        }
        AI.Storage.addEvent(ev, function () {
          setFeedback('Optimization event recorded (one aggregate entry' + (s && s.storePrompts === true ? ', with prompt text because storePrompts is ON' : ', no prompt text') + ').');
        });
      });
    }
  }

  function writeClipboard(text, okMessage) {
    if (!text) {
      setFeedback('Nothing to copy yet.');
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(text).then(function () {
          setFeedback(okMessage);
        }, function () {
          setFeedback('Clipboard access blocked by browser; select and copy manually (Ctrl+C).');
        });
        return;
      }
    } catch (e) { /* fall through */ }
    setFeedback('Clipboard not available; select and copy manually (Ctrl+C).');
  }

  function copyOptimized() {
    writeClipboard(lastOptimized, 'Optimized text copied to clipboard. (Copying never records an event.)');
  }

  function copyOriginal() {
    var ta = $('cmp-input');
    var text = lastOriginal || (ta && ta.value ? ta.value : '');
    writeClipboard(text, 'Original text copied to clipboard. (Copying never records an event.)');
  }

  function runBehaviorChecks() {
    var localBox = $('cmp-behavior-local');
    var protoBox = $('cmp-behavior-protocol');
    var disclaimerEl = $('cmp-behavior-disclaimer');
    if (!AI.BehaviorTester) {
      if (localBox) localBox.textContent = 'Behavior tester module unavailable.';
      return;
    }
    if (!lastOriginal.trim()) {
      if (localBox) localBox.innerHTML = '<p class="cmp-note">Enter a prompt and run Optimize &amp; Compare first.</p>';
      return;
    }
    var local = AI.BehaviorTester.runLocalChecks(lastOriginal, lastOptimized, optimizerOptions());
    var html = '';
    html += '<div class="cmp-behavior-summary ' + (local.passed ? 'cmp-pass' : 'cmp-fail') + '">' +
      (local.passed ? 'All local checks passed' : 'Some local checks need attention') +
      ' (' + local.passedCount + '/' + local.totalChecks + ', score ' + local.score + '/100)</div>';
    html += '<ul class="cmp-check-list">';
    for (var i = 0; i < local.checks.length; i++) {
      var c = local.checks[i];
      html += '<li class="' + (c.passed ? 'cmp-pass' : 'cmp-fail') + '"><strong>' +
        escapeHtml(c.label) + ':</strong> ' + (c.passed ? 'PASS' : 'CHECK') +
        ' - ' + escapeHtml(c.detail);
      if (c.missing && c.missing.length) {
        html += ' <span class="cmp-missing">Missing/affected: ' + escapeHtml(c.missing.slice(0, 8).join(' | ')) + '</span>';
      }
      html += '</li>';
    }
    html += '</ul>';
    html += '<p class="cmp-note">' + escapeHtml(local.disclaimer) + '</p>';
    if (localBox) localBox.innerHTML = html;

    var proto = AI.BehaviorTester.buildProtocol(lastOriginal, lastOptimized, {});
    lastProtocolText = AI.BehaviorTester.formatProtocolText(proto);
    if (protoBox) protoBox.textContent = lastProtocolText;
    if (disclaimerEl && local.disclaimer) disclaimerEl.textContent = local.disclaimer;
    setFeedback('Local behavior checks finished. Follow the protocol manually on your AI site to compare real responses.');
  }

  function comparePastedResponses() {
    var box = $('cmp-behavior-responses');
    var disclaimerEl = $('cmp-behavior-disclaimer');
    if (!AI.BehaviorTester) {
      if (box) box.textContent = 'Behavior tester module unavailable.';
      return;
    }
    var aEl = $('cmp-response-a');
    var bEl = $('cmp-response-b');
    var a = aEl ? String(aEl.value || '') : '';
    var b = bEl ? String(bEl.value || '') : '';
    var cmp = AI.BehaviorTester.compareResponses(lastOriginal, lastOptimized, a, b);
    if (disclaimerEl && cmp.disclaimer) disclaimerEl.textContent = cmp.disclaimer;
    if (!cmp.compared) {
      if (box) box.innerHTML = '<p class="cmp-note">' + escapeHtml(cmp.reason) + '</p>';
      return;
    }
    var html = '';
    html += '<div class="cmp-behavior-summary"><strong>' + escapeHtml(cmp.verdictLabel) + '</strong></div>';
    html += '<ul class="cmp-check-list">';
    html += '<li>Vocabulary overlap (Jaccard): ' + cmp.similarityPercent + '%</li>';
    html += '<li>Word counts: A = ' + cmp.wordsA + ', B = ' + cmp.wordsB + ' (length ratio ' + cmp.lengthRatio + ')</li>';
    html += '<li>Format: A JSON=' + (cmp.formatA.isJson ? 'yes' : 'no') + ', bullets=' + cmp.formatA.bullets +
      '; B JSON=' + (cmp.formatB.isJson ? 'yes' : 'no') + ', bullets=' + cmp.formatB.bullets + '</li>';
    html += '</ul>';
    for (var n = 0; n < cmp.notes.length; n++) {
      html += '<div class="cmp-note">- ' + escapeHtml(cmp.notes[n]) + '</div>';
    }
    if (cmp.termsOnlyInResponseA.length) {
      html += '<div class="cmp-note">Terms only in A: ' + escapeHtml(cmp.termsOnlyInResponseA.join(', ')) + '</div>';
    }
    if (cmp.termsOnlyInResponseB.length) {
      html += '<div class="cmp-note">Terms only in B: ' + escapeHtml(cmp.termsOnlyInResponseB.join(', ')) + '</div>';
    }
    html += '<p class="cmp-disclaimer">' + escapeHtml(cmp.disclaimer) + '</p>';
    if (box) box.innerHTML = html;
  }

  function init() {
    if (typeof document === 'undefined') return;
    if (AI.Storage && typeof AI.Storage.getSettings === 'function') {
      AI.Storage.getSettings(function (s) {
        pageSettings = s || null;
        applyThemeFromSettings(s);
      });
      if (typeof AI.Storage.onChange === 'function') {
        AI.Storage.onChange(function (changes) {
          if (changes && !changes['ats.settings']) return;
          AI.Storage.getSettings(function (s) {
            pageSettings = s || null;
            applyThemeFromSettings(s);
          });
        });
      }
    }
    if (AI.BehaviorTester && $('cmp-behavior-disclaimer')) {
      $('cmp-behavior-disclaimer').textContent = AI.BehaviorTester.DISCLAIMER;
    }
    var on = function (id, fn) { var el = $(id); if (el) el.addEventListener('click', fn); };
    on('cmp-optimize-btn', runComparison);
    on('cmp-accept-btn', acceptOptimized);
    on('cmp-reject-btn', rejectOptimized);
    on('cmp-restore-btn', restoreOriginal);
    on('cmp-record-btn', recordEvent);
    on('cmp-copy-btn', copyOptimized);
    on('cmp-copy-original-btn', copyOriginal);
    on('cmp-behavior-run-btn', runBehaviorChecks);
    on('cmp-protocol-copy-btn', function () { writeClipboard(lastProtocolText, 'Test protocol copied to clipboard.'); });
    on('cmp-compare-responses-btn', comparePastedResponses);
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})();
