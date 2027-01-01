/**
 * promptOptimizer.js
 * Local prompt optimization engine.
 *
 * Conservative transformations on plain prose segments only:
 *  - collapse repeated spaces/tabs (never inside protected segments)
 *  - remove redundant sentence openers ("Note that", "In my opinion", ...)
 *  - remove obvious filler words / hedge phrases
 *  - remove exact duplicate instructions/sentences (one copy always remains)
 *  - OPTIONAL (off by default): compressLogLines whitespace on plain log lines
 *
 * Protected technical segments (fenced/indented code, inline code, JSON,
 * stack traces, error logs, technical configs, URLs, quoted strings) are
 * classified by ContentClassifier and never rewritten.
 *
 * Acceptance pipeline (optimizeWithValidation):
 *  1. Produce candidate text (protected spans verbatim).
 *  2. Validate via AI.ValidationEngine.validate (called dynamically so it
 *     can be audited or replaced) - constraints, formats, protected spans,
 *     log fields, Devanagari and content words.
 *  3. Check provider-aware offline token estimate; if the estimate does not
 *     increase savings (savedTokens <= 0 and not explicitly allowed), keep
 *     the original text rather than claiming a saving.
 *
 * Classic script - no modules. ASCII-only source.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});

  // Words that are removable filler without changing task constraints or
  // certainty. Intentionally excludes modal verbs, negations, "important",
  // and uncertainty markers ("maybe", "perhaps") and adverbial "well".
  var REMOVE_WORDS = [
    'just', 'actually', 'basically', 'simply', 'really', 'very', 'quite',
    'um', 'uh', 'uhh', 'hmm',
    'eh', 'ok', 'okay', 'thanks', 'btw', 'fyi'
  ];

  // Multi-word speaker-framing phrases (longest first so trailing "that"
  // is consumed together with "I think that" instead of leaving ", that").
  var REMOVE_PHRASES = [
    'as an ai language model', 'as a language model', 'as an ai',
    'in my opinion', 'to be honest',
    'i think that', 'i feel that', 'i believe that', 'i guess that', 'i suppose that',
    'i think', 'i feel', 'i guess', 'i believe'
  ];

  // Transparent rule catalog (surfaced in explanation UI and docs).
  var RULES = [
    { id: 'protect-technical', label: 'Protect technical content', detail: 'Code blocks, inline code, JSON, configs, stack traces, logs, URLs, quotes and numbers are kept verbatim by default.' },
    { id: 'collapse-spaces', label: 'Collapse extra spaces', detail: 'Repeated spaces/tabs in prose become a single space; whitespace inside protected segments is untouched.' },
    { id: 'dedupe-instructions', label: 'Remove duplicate instructions', detail: 'Exact repeated instructions (ignoring case/punctuation) are stated once instead of twice.' },
    { id: 'strip-openers', label: 'Strip redundant openers', detail: 'Removes framing phrases like "Note that" or "In my opinion" at the start of a sentence.' },
    { id: 'remove-fillers', label: 'Remove filler words', detail: 'Removes discourse fillers like "just" or "actually" outside protected spans. Never removes negations, modals or "important".' },
    { id: 'compress-logs-optin', label: 'Optional log space compression (OFF by default)', detail: 'Only when enabled: collapses spaces outside quotes on plain log lines; never touches timestamps, error codes, file paths, line numbers or stack frames.' },
    { id: 'validate-or-revert', label: 'Validate or keep original', detail: 'If constraints, formats, protected content or content words are lost - or the offline token estimate does not decrease - the original prompt is kept.' }
  ];

  var OPENER_DEFS = [
    { label: 'Note that / Please note', re: /(?:Please note(?:\s+that)?|Note that|Note:)\b\s*[,:\-]?\s*/gi, anchored: /^(?:Please note(?:\s+that)?|Note that)\b\s*[,:\-]?\s*|^Note:\s*/i },
    { label: 'In my opinion / Personally', re: /\b(?:In my opinion|Personally)\b\s*,?\s*/gi, anchored: /^(?:In my opinion|Personally)\b\s*,?\s*/i },
    { label: 'I think / I feel (that)', re: /\bI\s+(?:think|feel|believe|guess|suppose)(?:\s+that)?\b\s*,?\s*/gi, anchored: /^I\s+(?:think|feel|believe|guess|suppose)(?:\s+that)?\b\s*,?\s*/i },
    { label: 'Basically / Actually / To put it simply', re: /\b(?:To put it simply|Basically|Actually|In short|In summary|TL;DR|Paraphrasing)\b\s*[,!:]?\s*/gi, anchored: /^(?:To put it simply|Basically|Actually|In short|In summary|TL;DR|Paraphrasing)\b\s*[,!:]?\s*/i },
    { label: 'Leading "Please"', re: /^Please\s+/gim, anchored: /^Please\s+/i }
  ];

  var lastCounters = {
    fillers: 0, duplicates: 0, phrases: 0, openers: 0, whitespace: 0, logLines: 0
  };

  function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function resetCounters() {
    lastCounters = { fillers: 0, duplicates: 0, phrases: 0, openers: 0, whitespace: 0, logLines: 0 };
  }

  function countMatches(re, text) {
    if (!text) return 0;
    var m = text.match(re);
    return m ? m.length : 0;
  }

  function countOccurrencesCI(text, sub) {
    if (!text || !sub) return 0;
    return text.toLowerCase().split(sub.toLowerCase()).length - 1;
  }

  function countWordCI(text, word) {
    var re = new RegExp('\\b' + escapeRegex(word) + '\\b', 'gi');
    return countMatches(re, text);
  }

  // ---------------------------------------------------------------------
  // Segment splitting (protected content is passed through untouched)
  // ---------------------------------------------------------------------
  function legacySplit(text) {
    var segments = [];
    var pattern = /```[\s\S]*?```|`[^`\n]+`|https?:\/\/[^\s)]+|"[^"\n]*"|'[^'\n]*'/g;
    var last = 0;
    var m;
    function typeOf(tok) {
      if (tok.indexOf('```') === 0) return 'code';
      if (tok.charAt(0) === '`') return 'inline-code';
      if (/^https?:\/\//.test(tok)) return 'url';
      return 'quote';
    }
    while ((m = pattern.exec(text)) !== null) {
      if (m.index > last) segments.push({ type: 'text', value: text.substring(last, m.index), protected: false });
      segments.push({ type: typeOf(m[0]), value: m[0], protected: true, compressible: false });
      last = pattern.lastIndex;
    }
    if (last < text.length) segments.push({ type: 'text', value: text.substring(last), protected: false });
    return segments;
  }

  function splitIntoSegments(text) {
    if (AI.ContentClassifier && typeof AI.ContentClassifier.segment === 'function') {
      return AI.ContentClassifier.segment(text);
    }
    return legacySplit(text);
  }

  // ---------------------------------------------------------------------
  // Text transformations (plain prose segments only)
  // ---------------------------------------------------------------------
  function collapseSpaces(t) {
    var count = countMatches(/[ \t]{2,}/g, t);
    lastCounters.whitespace += count;
    return t.replace(/[ \t]{2,}/g, ' ');
  }

  function removeWord(t, w) {
    var re = new RegExp('\\b' + escapeRegex(w) + '\\b', 'gi');
    var removedHere = 0;
    var out = t.replace(re, function (match, offset, str) {
      if (w === 'well') {
        var before = str.slice(Math.max(0, offset - 3), offset).toLowerCase();
        var after = str.slice(offset + match.length, offset + match.length + 4).toLowerCase();
        if (before === 'as ' || /^\s+as\b/.test(after)) return match;
      }
      removedHere++;
      return '';
    });
    lastCounters.fillers += removedHere;
    return out;
  }

  function removePhrase(t, p) {
    var re = new RegExp('\\b' + escapeRegex(p) + '\\b', 'gi');
    var removedHere = 0;
    var out = t.replace(re, function () {
      removedHere++;
      return '';
    });
    lastCounters.phrases += removedHere;
    return out;
  }

  function splitSentencesPreserve(text) {
    var parts = [];
    if (!text) return parts;
    // Avoid splitting after common abbreviations like "Dr." by checking
    // boundary character context: '.' preceded by a 1-4 letter title only
    // splits if the next word is clearly capitalized and not a continuation?
    // Simpler and exact: boundaries are runs of .!? followed by whitespace,
    // EXCEPT titles like Dr./Mr./Ms./Prof./St. which never end a sentence here.
    var re = /[.!?]+(?=\s|$)/g;
    var last = 0;
    var m;
    while ((m = re.exec(text)) !== null) {
      var end = re.lastIndex;
      var piece = text.slice(last, end);
      var trimmedPiece = piece.replace(/\s+$/, '');
      if (/\.(?:\s*)$/.test(piece) && /\b(?:Dr|Mr|Mrs|Ms|Prof|Sr|Jr|St|vs|etc)\.$/i.test(trimmedPiece)) {
        // Do not split on title abbreviation; continue scanning.
        continue;
      }
      parts.push(piece);
      last = end;
    }
    if (last < text.length) parts.push(text.slice(last));
    return parts;
  }

  function normalizeKey(s) {
    return s.toLowerCase().replace(/[^a-z0-9\u0900-\u097F]/g, '').replace(/\s+/g, ' ').trim();
  }

  function cleanSentence(raw) {
    var leadMatch = raw.match(/^\s*/);
    var leadWs = leadMatch ? leadMatch[0] : '';
    var body = raw.slice(leadWs.length);
    if (!body) return raw;

    var anyStripped = false;
    for (var pass = 0; pass < 5; pass++) {
      var before = body;
      for (var i = 0; i < OPENER_DEFS.length; i++) {
        var re = OPENER_DEFS[i].anchored;
        var m = re.exec(body);
        if (m) {
          lastCounters.openers++;
          body = body.slice(m[0].length);
          anyStripped = true;
        }
      }
      // Tidy leading comma/colon left behind by removed chained openers only.
      if (anyStripped) body = body.replace(/^\s*[,;:]\s+/, '');
      if (body === before || body.trim() === '') break;
    }
    if (body.trim() === '') return '';
    if (anyStripped && !/[\p{L}\p{N}]/u.test(body)) return '';
    return leadWs + body;
  }

  function cleanBodyFillers(body) {
    var removedBefore = lastCounters.fillers + lastCounters.phrases;
    for (var j = 0; j < REMOVE_PHRASES.length; j++) {
      body = removePhrase(body, REMOVE_PHRASES[j]);
    }
    for (var i = 0; i < REMOVE_WORDS.length; i++) {
      body = removeWord(body, REMOVE_WORDS[i]);
    }
    var removedAny = (lastCounters.fillers + lastCounters.phrases) > removedBefore;
    body = body.replace(/[ \t]{2,}/g, ' ');
    // Tidy spaces left before punctuation by removed words.
    body = body.replace(/[ \t]+([,.;:!?])/g, '$1');
    body = body.replace(/[ \t]+([)\]])/g, '$1');
    body = body.replace(/([(\[])[ \t]+/g, '$1');
    if (removedAny) {
      // Drop a dangling comma/semicolon left at the start by a removed opener/hedge.
      body = body.replace(/^[ \t]*[,;]+[ \t]+/, '');
      // Collapse a dangling comma left right before sentence-ending punctuation
      // (e.g. "..., okay?" -> "...?"), and empty brackets left by removed fillers.
      body = body.replace(/,[ \t]*(?=[.!?])/g, '');
      body = body.replace(/,{2,}/g, ',');
      body = body.replace(/\(\s*\)|\[\s*\]/g, '');
    }
    return body;
  }

  function transformSentences(text) {
    var parts = splitSentencesPreserve(text);
    var seenRaw = Object.create(null);
    var seenClean = Object.create(null);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var raw = parts[i];
      var keyRaw = normalizeKey(raw);
      if (keyRaw && seenRaw[keyRaw]) {
        lastCounters.duplicates++;
        continue;
      }
      var cleaned = cleanSentence(raw);
      var leadMatch = cleaned.match(/^\s*/);
      var leadWs = leadMatch ? leadMatch[0] : '';
      var body = cleanBodyFillers(cleaned.slice(leadWs.length));
      // Remove spaces/tabs orphaned at the start of the body by a removed
      // leading word (the sentence's own separator lives in leadWs).
      body = body.replace(/^[ \t]+/, '');
      if (!body || !/[\p{L}\p{N}]/u.test(body)) {
        if (/[\p{L}\p{N}]/u.test(raw)) {
          // Whole sentence consisted only of removable openers/fillers; drop it
          // (keeping the next sentence's own leading separator intact).
          continue;
        }
        out.push(raw);
        continue;
      }
      var finalPiece = leadWs + body;
      var keyClean = normalizeKey(finalPiece);
      if (keyClean && seenClean[keyClean]) {
        lastCounters.duplicates++;
        if (keyRaw) seenRaw[keyRaw] = true;
        continue;
      }
      if (keyRaw) seenRaw[keyRaw] = true;
      if (keyClean) seenClean[keyClean] = true;
      out.push(finalPiece);
    }
    return out.join('');
  }

  function transformText(text) {
    if (text.trim() === '') return text;
    var t = collapseSpaces(text);
    t = transformSentences(t);
    return t;
  }

  function isCompressLogs(options) {
    return !!(options && (options.compressLogs === true || (options.settings && options.settings.compressLogs === true)));
  }

  function estimatePairSafe(original, optimized, platform) {
    if (AI.TokenEstimator && typeof AI.TokenEstimator.estimatePair === 'function') {
      return AI.TokenEstimator.estimatePair(original, optimized, platform);
    }
    var Tokenizer = AI.Tokenizer || {};
    var fn = typeof Tokenizer.estimateFor === 'function'
      ? function (t) { return Tokenizer.estimateFor(t, platform); }
      : (typeof Tokenizer.estimate === 'function' ? Tokenizer.estimate : function (t) { return Math.ceil(t.length / 4); });
    var t0 = fn(original);
    var t1 = fn(optimized);
    return {
      originalTokens: t0,
      optimizedTokens: t1,
      savedTokens: t0 - t1,
      savedPercent: t0 > 0 ? Math.round(((t0 - t1) / t0) * 1000) / 10 : 0
    };
  }

  function buildStats(original, optimized, options) {
    options = options || {};
    var platform = options.platform || (options.settings && options.settings.platform) || null;
    var pair = estimatePairSafe(original, optimized, platform);
    return {
      originalTokens: pair.originalTokens,
      optimizedTokens: pair.optimizedTokens,
      savedTokens: pair.savedTokens,
      savedPercent: pair.savedPercent,
      platform: platform || 'generic',
      method: pair.method || 'offline-heuristic',
      label: pair.label || 'Offline estimate',
      isOfflineEstimate: true,
      disclaimer: 'Offline estimate (heuristic local estimator with provider adjustments), not an official model tokenizer count. Actual AI provider tokens may differ.',
      removedFillers: lastCounters.fillers,
      removedRedundantPhrases: lastCounters.phrases,
      removedDuplicateInstructions: lastCounters.duplicates,
      removedOpeners: lastCounters.openers,
      collapsedWhitespace: lastCounters.whitespace,
      logLinesCompressed: lastCounters.logLines
    };
  }

  function uniqueList(arr) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      if (!seen['$' + arr[i]]) { seen['$' + arr[i]] = true; out.push(arr[i]); }
    }
    return out;
  }

  function buildExplanation(original, resultOrOptimized, options) {
    original = typeof original === 'string' ? original : '';
    var res = typeof resultOrOptimized === 'string'
      ? { text: resultOrOptimized, changed: resultOrOptimized !== original, reason: resultOrOptimized !== original ? 'ok' : 'no-change', validation: null, stats: null }
      : (resultOrOptimized || { text: original, changed: false, reason: 'no-change' });
    options = options || {};
    var optimized = typeof res.text === 'string' ? res.text : original;

    var removed = [];
    var removedSummary = [];
    var reasons = [];
    var rulesApplied = [];

    // Fillers
    for (var i = 0; i < REMOVE_WORDS.length; i++) {
      var w = REMOVE_WORDS[i];
      var diffW = countWordCI(original, w) - countWordCI(optimized, w);
      if (diffW > 0) {
        removed.push({ type: 'filler-word', text: w, count: diffW, reason: 'Discourse filler outside protected content; task instructions unaffected.' });
      }
    }
    var fillerCount = 0;
    for (var rf = 0; rf < removed.length; rf++) if (removed[rf].type === 'filler-word') fillerCount += removed[rf].count;
    if (fillerCount > 0) {
      removedSummary.push(fillerCount + ' filler word' + (fillerCount === 1 ? '' : 's') + ' (' + removed.filter(function (r) { return r.type === 'filler-word'; }).map(function (r) { return '"' + r.text + '"' + (r.count > 1 ? ' x' + r.count : ''); }).join(', ') + ')');
      reasons.push('Removed conversational filler words that do not add requirements, negations, or constraints.');
      rulesApplied.push('remove-fillers');
    }

    // Phrases
    for (var p = 0; p < REMOVE_PHRASES.length; p++) {
      var ph = REMOVE_PHRASES[p];
      var diffP = countOccurrencesCI(original, ph) - countOccurrencesCI(optimized, ph);
      if (diffP > 0) {
        removed.push({ type: 'filler-phrase', text: ph, count: diffP, reason: 'Speaker-framing phrase; removing it leaves the underlying instruction intact.' });
      }
    }
    var phraseItems = removed.filter(function (r) { return r.type === 'filler-phrase'; });
    if (phraseItems.length) {
      var pc = 0;
      phraseItems.forEach(function (x) { pc += x.count; });
      removedSummary.push(pc + ' hedge/framing phrase' + (pc === 1 ? '' : 's'));
      reasons.push('Removed speaker-framing hedges (e.g. "I think that", "in my opinion") while keeping the task directive.');
      rulesApplied.push('remove-fillers');
    }

    // Openers (prefer exact per-run counter from this optimization; fall back to diff)
    if (res.stats && typeof res.stats.removedOpeners === 'number') {
      if (res.stats.removedOpeners > 0) {
        for (var od2 = 0; od2 < OPENER_DEFS.length; od2++) {
          var def2 = OPENER_DEFS[od2];
          var os1 = countOpenerStarts(original, def2.anchored);
          var os2 = countOpenerStarts(optimized, def2.anchored);
          if (os1 > os2) {
            removed.push({ type: 'opener', text: def2.label, count: os1 - os2, reason: 'Redundant sentence opener removed at sentence start.' });
          }
        }
        if (!removed.some(function (r) { return r.type === 'opener'; })) {
          removed.push({ type: 'opener', text: 'sentence openers', count: res.stats.removedOpeners, reason: 'Redundant sentence opener removed at sentence start.' });
        }
        rulesApplied.push('strip-openers');
      }
    } else {
      for (var od = 0; od < OPENER_DEFS.length; od++) {
        var def = OPENER_DEFS[od];
        var origStarts = countOpenerStarts(original, def.anchored);
        var optStarts = countOpenerStarts(optimized, def.anchored);
        if (origStarts > optStarts) {
          removed.push({ type: 'opener', text: def.label, count: origStarts - optStarts, reason: 'Redundant sentence opener removed at sentence start.' });
          rulesApplied.push('strip-openers');
        }
      }
    }
    var openersRemoved = removed.filter(function (r) { return r.type === 'opener'; });
    if (openersRemoved.length) {
      var oc = 0;
      openersRemoved.forEach(function (x) { oc += x.count; });
      removedSummary.push(oc + ' redundant sentence opener' + (oc === 1 ? '' : 's') + ' (' + openersRemoved.map(function (x) { return x.text; }).join(', ') + ')');
      reasons.push('Stripped redundant lead-in openers without dropping the instruction that follows.');
    }

    // Duplicate sentences
    var origParts = splitSentencesPreserve(original);
    var optParts = splitSentencesPreserve(optimized);
    var optKeys = Object.create(null);
    for (var oi = 0; oi < optParts.length; oi++) {
      var ok = normalizeKey(optParts[oi]);
      if (ok) optKeys[ok] = (optKeys[ok] || 0) + 1;
    }
    var seenOrig = Object.create(null);
    for (var di = 0; di < origParts.length; di++) {
      var dk = normalizeKey(origParts[di]);
      if (!dk || seenOrig[dk]) continue;
      seenOrig[dk] = true;
      var totalInOrig = 0;
      for (var dj = 0; dj < origParts.length; dj++) if (normalizeKey(origParts[dj]) === dk) totalInOrig++;
      var keptCount = optKeys[dk] || 0;
      if (totalInOrig > 1 && totalInOrig > keptCount && keptCount >= 1) {
        var sample = origParts[di].trim();
        removed.push({ type: 'duplicate', text: sample.length > 90 ? sample.slice(0, 87) + '...' : sample, count: totalInOrig - keptCount, reason: 'Exact duplicate instruction removed; one full copy is still present.' });
      }
    }
    var dups = removed.filter(function (r) { return r.type === 'duplicate'; });
    if (res.stats && typeof res.stats.removedDuplicateInstructions === 'number' &&
        res.stats.removedDuplicateInstructions > dups.reduce(function (a, x) { return a + x.count; }, 0)) {
      // Count cleaned-duplicate removals not visible from raw-sentence keys alone.
      dups.push({
        type: 'duplicate',
        text: 'repeated instruction after cleanup',
        count: res.stats.removedDuplicateInstructions - dups.reduce(function (a, x) { return a + x.count; }, 0),
        reason: 'Instruction became an exact repeat of an earlier one and was stated once.'
      });
    }
    if (dups.length) {
      var dc = 0;
      dups.forEach(function (x) { dc += x.count; });
      removedSummary.push(dc + ' duplicate instruction/sentence' + (dc === 1 ? '' : 's'));
      reasons.push('Removed repeated copies of identical instructions; each distinct instruction remains at least once.');
      rulesApplied.push('dedupe-instructions');
    }

    // Whitespace (prose segments only - log whitespace is reported separately below)
    var wsOrig = 0;
    var wsOpt = 0;
    if (AI.ContentClassifier && typeof AI.ContentClassifier.segment === 'function') {
      var oSegs = AI.ContentClassifier.segment(original);
      for (var wi = 0; wi < oSegs.length; wi++) {
        if (oSegs[wi].type === 'text') wsOrig += countMatches(/[ \t]{2,}/g, oSegs[wi].value);
      }
      var pSegs = AI.ContentClassifier.segment(optimized);
      for (var wj = 0; wj < pSegs.length; wj++) {
        if (pSegs[wj].type === 'text') wsOpt += countMatches(/[ \t]{2,}/g, pSegs[wj].value);
      }
    } else {
      wsOrig = countMatches(/[ \t]{2,}/g, original);
      wsOpt = countMatches(/[ \t]{2,}/g, optimized);
    }
    if (wsOrig > wsOpt) {
      removed.push({ type: 'whitespace', text: 'repeated spaces/tabs', count: wsOrig - wsOpt, reason: 'Collapsed runs of spaces outside protected segments.' });
      removedSummary.push((wsOrig - wsOpt) + ' extra whitespace run' + (wsOrig - wsOpt === 1 ? '' : 's'));
      reasons.push('Normalized repeated spaces in prose; protected blocks and inline code keep their exact spacing.');
      rulesApplied.push('collapse-spaces');
    }

    // Log compression (only counted on log segments when opt-in flag is enabled)
    if (isCompressLogs(options) && res.changed &&
        AI.ContentClassifier && typeof AI.ContentClassifier.segment === 'function' &&
        typeof AI.ContentClassifier.compressLogText === 'function') {
      var logSegs = AI.ContentClassifier.segment(original).filter(function (s) { return s.type === 'error-log'; });
      var countedLog = Object.create(null);
      var logWsSaved = 0;
      for (var li = 0; li < logSegs.length; li++) {
        var lv = logSegs[li].value;
        if (countedLog[lv]) continue;
        countedLog[lv] = true;
        var comp = AI.ContentClassifier.compressLogText(lv).text;
        if (comp !== lv && optimized.indexOf(comp) !== -1 && optimized.indexOf(lv) === -1) {
          logWsSaved += (lv.length - comp.length);
        }
      }
      if (logWsSaved > 0) {
        removed.push({ type: 'log-whitespace', text: 'spaces outside quotes on plain log lines', count: logWsSaved, reason: 'Opt-in log spacing compression; timestamps, codes, paths and line numbers untouched.' });
        removedSummary.push('excess spacing on plain log lines (' + logWsSaved + ' space/tab characters)');
        reasons.push('Optional log compression collapsed extra spacing on non-stack log lines only; stack traces were untouched.');
        rulesApplied.push('compress-logs-optin');
      }
    }

    // Preserved items (from shared classifier)
    var preserved = [];
    var preservedSummary = [];
    if (AI.ContentClassifier && typeof AI.ContentClassifier.segment === 'function') {
      var segs = AI.ContentClassifier.segment(original);
      var byType = Object.create(null);
      var labels = {
        'code': 'Code blocks / indented code',
        'inline-code': 'Inline code',
        'json': 'JSON blocks',
        'stack-trace': 'Stack traces',
        'error-log': 'Error logs',
        'config': 'Technical configs',
        'url': 'URLs',
        'quote': 'Quoted strings'
      };
      var order = ['code', 'inline-code', 'json', 'stack-trace', 'error-log', 'config', 'url', 'quote'];
      for (var si = 0; si < segs.length; si++) {
        var s = segs[si];
        if (!s.protected) continue;
        if (!byType[s.type]) byType[s.type] = { category: s.type, label: labels[s.type] || s.type, values: [], verbatim: true };
        if (byType[s.type].values.indexOf(s.value) === -1) byType[s.type].values.push(s.value);
      }
      for (var o = 0; o < order.length; o++) {
        var cat = order[o];
        if (!byType[cat]) continue;
        var entry = byType[cat];
        entry.count = entry.values.length;
        if (cat === 'error-log' && isCompressLogs(options)) {
          entry.verbatim = false;
          entry.note = 'Log content preserved; opt-in space compression may collapse non-quoted spaces on plain log lines.';
        }
        var stillPresent = entry.values.every(function (v) {
          if (cat === 'error-log' && isCompressLogs(options)) {
            return optimized.replace(/\s+/g, '').indexOf(v.replace(/\s+/g, '')) !== -1;
          }
          return optimized.indexOf(v) !== -1;
        });
        entry.allPresent = stillPresent;
        preserved.push(entry);
        preservedSummary.push(entry.label + ' (' + entry.count + ') ' + (stillPresent ? 'preserved' : 'CHECK'));
      }
    }

    // Constraint / format / language preservation summary
    var constraintsFound = CONSTRAINT_SUMMARY_MARKERS.filter(function (m) { return m.re.test(original); }).map(function (m) { return m.label; });
    if (constraintsFound.length) {
      preservedSummary.push('Constraint/negation markers: ' + uniqueList(constraintsFound).join(', '));
    }
    if (/[\u0900-\u097F]/.test(original)) {
      preserved.push({ category: 'devanagari', label: 'Nepali/Devanagari text', count: 1, allPresent: true });
      preservedSummary.push('Nepali/Devanagari text (byte-preserved)');
    }
    var numbersCount = uniqueList((original.match(/\p{Nd}+(?:\.\p{Nd}+)?/gu) || [])).length;
    if (numbersCount > 0) preservedSummary.push('Numbers (' + numbersCount + ') preserved');

    // Safety status
    var validation = res.validation || null;
    var safetyStatus = 'not-applied';
    var safetyLabel = '';
    if (res.reason === 'validation-failed') {
      safetyStatus = 'rejected';
      safetyLabel = 'Candidate rejected by safety validation - original kept';
    } else if (res.reason === 'no-token-savings') {
      safetyStatus = 'not-applied';
      safetyLabel = 'Original kept - offline estimate showed no token saving';
    } else if (res.changed && validation && validation.valid) {
      safetyStatus = 'passed';
      safetyLabel = 'Passed local safety validation';
    } else if (res.changed) {
      safetyStatus = 'unvalidated';
      safetyLabel = 'Changed without validation result';
    } else {
      safetyStatus = 'not-applied';
      safetyLabel = 'Original unchanged (no safe optimization needed or found)';
    }

    var tokens = res.stats || null;
    if (tokens) {
      if (tokens.savedTokens > 0) {
        reasons.push('Offline estimate: ' + tokens.originalTokens + ' -> ' + tokens.optimizedTokens + ' tokens (saves ' + tokens.savedTokens + ', ' + tokens.savedPercent + '%).');
      } else if (tokens.savedTokens === 0) {
        reasons.push('Offline estimate: no estimated token reduction (' + tokens.originalTokens + ' tokens).');
      } else {
        reasons.push('Offline estimate: optimized text was not shorter in estimated tokens (' + tokens.savedTokens + ' tokens).');
      }
    } else if (!res.changed) {
      reasons.push('No safe change reduced estimated tokens while passing local checks, so the original text was kept.');
    }

    if (reasons.length === 0) {
      reasons.push('No removable filler or duplicates found outside protected content.');
    }

    return {
      changed: !!res.changed,
      reason: res.reason || (res.changed ? 'ok' : 'no-change'),
      removed: removed,
      removedSummary: removedSummary,
      preserved: preserved,
      preservedSummary: uniqueList(preservedSummary),
      reasons: uniqueList(reasons),
      rulesApplied: uniqueList(rulesApplied),
      validation: validation,
      tokens: tokens,
      compressLogs: isCompressLogs(options),
      safetyStatus: safetyStatus,
      safetyLabel: safetyLabel,
      disclaimer: 'Local offline estimate and heuristic checks. Passing checks reduces accidental meaning loss but cannot prove identical model responses.'
    };
  }

  function countOpenerStarts(text, anchoredRe) {
    // Check start of text and after newline or sentence-ending punctuation.
    var flags = anchoredRe.flags.indexOf('m') >= 0 ? anchoredRe.flags : anchoredRe.flags + 'm';
    var bodyFlags = flags.replace(/g/g, '');
    var count = 0;
    var segments = text.split(/\n/);
    for (var s = 0; s < segments.length; s++) {
      var line = segments[s];
      // Also check after sentence-ending punctuation inside the line.
      var chunks = line.split(/[.!?]+\s+/);
      for (var c = 0; c < chunks.length; c++) {
        var re = new RegExp(anchoredRe.source, bodyFlags);
        if (re.test(chunks[c])) count++;
      }
    }
    return count;
  }

  var CONSTRAINT_SUMMARY_MARKERS = [
    { label: 'not', re: /\bnot\b/i },
    { label: 'never', re: /\bnever\b/i },
    { label: 'must', re: /\bmust\b/i },
    { label: 'only', re: /\bonly\b/i },
    { label: 'except', re: /\bexcept\b/i },
    { label: 'without', re: /\bwithout\b/i },
    { label: 'at least', re: /\bat\s+least\b/i },
    { label: 'at most', re: /\bat\s+most\b/i },
    { label: 'before', re: /\bbefore\b/i },
    { label: 'after', re: /\bafter\b/i },
    { label: 'avoid', re: /\bavoid\b/i }
  ];

  // ---------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------
  function escapeHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function listHtml(items, emptyText) {
    if (!items || !items.length) return '<li>' + escapeHtml(emptyText || 'None') + '</li>';
    var out = [];
    for (var i = 0; i < items.length; i++) out.push('<li>' + escapeHtml(items[i]) + '</li>');
    return out.join('');
  }

  function formatExplanationHtml(expl) {
    if (!expl || typeof expl !== 'object') return '';
    var out = [];
    out.push('<div class="ats-explain" data-role="explanation">');
    out.push('<div class="ats-explain-status ats-explain-' + escapeHtml(expl.safetyStatus || 'not-applied') + '">' + escapeHtml(expl.safetyLabel || '') + '</div>');
    out.push('<div class="ats-explain-sec"><strong>What changed / removed</strong><ul class="ats-explain-list">' +
      listHtml(expl.removedSummary, 'Nothing removed - original text kept unchanged.') + '</ul></div>');
    out.push('<div class="ats-explain-sec"><strong>What was preserved</strong><ul class="ats-explain-list">' +
      listHtml(expl.preservedSummary, 'All original content kept.') + '</ul></div>');
    out.push('<div class="ats-explain-sec"><strong>Why (transparent rules)</strong><ul class="ats-explain-list">' +
      listHtml(expl.reasons, 'No explanation available.') + '</ul></div>');
    if (expl.tokens && typeof expl.tokens.originalTokens === 'number') {
      var t = expl.tokens;
      out.push('<div class="ats-explain-tokens">Estimated tokens (' + escapeHtml(t.label || 'Offline estimate') +
        ', ' + escapeHtml(t.platform || 'generic') + '): ' + t.originalTokens + ' -> ' + t.optimizedTokens +
        ', saved ' + t.savedTokens + ' (' + t.savedPercent + '%)</div>');
      out.push('<div class="ats-explain-note">' + escapeHtml(t.disclaimer || '') + '</div>');
    }
    if (expl.validation && expl.validation.issues && expl.validation.issues.length) {
      out.push('<div class="ats-explain-note">Validation notes: ' + escapeHtml(expl.validation.issues.join('; ')) + '</div>');
    }
    out.push('<div class="ats-explain-note">' + escapeHtml(expl.disclaimer || '') + '</div>');
    out.push('</div>');
    return out.join('');
  }

  var PromptOptimizer = {
    RULES: RULES,
    getRules: function () { return RULES.slice(); },
    formatExplanationHtml: formatExplanationHtml,
    buildExplanationHtml: function (original, result, options) {
      return formatExplanationHtml(buildExplanation(original, result, options));
    },

    optimize: function (text, options) {
      if (typeof text !== 'string') {
        return { text: '', changed: false, stats: null };
      }
      if (text.trim() === '') {
        return { text: text, changed: false, stats: null };
      }
      options = options || {};
      var compressLogs = isCompressLogs(options);
      resetCounters();
      var segments = splitIntoSegments(text);
      var out = [];
      for (var i = 0; i < segments.length; i++) {
        var seg = segments[i];
        if (seg.type === 'text') {
          out.push(transformText(seg.value));
        } else if (seg.type === 'error-log' && compressLogs && seg.compressible !== false &&
                   AI.ContentClassifier && typeof AI.ContentClassifier.compressLogText === 'function') {
          var r = AI.ContentClassifier.compressLogText(seg.value);
          lastCounters.logLines += r.linesCompressed;
          out.push(r.text);
        } else {
          // Protected segment: keep verbatim.
          out.push(seg.value);
        }
      }
      var optimized = out.join('');
      // NOTE: do NOT run collapseSpaces on the joined output here; that would
      // alter whitespace inside protected code blocks, inline code and quotes.
      var changed = optimized !== text;
      var result = { text: optimized, changed: changed, stats: null };
      if (changed) {
        result.stats = buildStats(text, optimized, options);
      }
      return result;
    },

    optimizeWithValidation: function (text, options) {
      options = options || {};
      var originalText = (typeof text === 'string' ? text : '');
      var result = this.optimize(text, options);
      if (!result.changed || !result.text || result.text.trim() === '') {
        return {
          text: originalText,
          changed: false,
          reason: 'no-change',
          validation: null,
          stats: null
        };
      }
      // Dynamic lookup so tests/audits can monkeypatch AI.ValidationEngine.validate.
      var validation = null;
      if (AI.ValidationEngine && typeof AI.ValidationEngine.validate === 'function') {
        validation = AI.ValidationEngine.validate(text, result.text, options);
      }
      if (!validation || !validation.valid) {
        return {
          text: originalText,
          changed: false,
          reason: 'validation-failed',
          validation: validation || { valid: false, issues: ['validation unavailable'] },
          stats: result.stats
        };
      }
      var allowZeroOrNegative = options.allowZeroOrNegative === true;
      if (!allowZeroOrNegative && result.stats && result.stats.savedTokens <= 0) {
        return {
          text: originalText,
          changed: false,
          reason: 'no-token-savings',
          validation: validation,
          stats: result.stats
        };
      }
      return {
        text: result.text,
        changed: true,
        reason: 'ok',
        validation: validation,
        stats: result.stats
      };
    },

    buildExplanation: buildExplanation,
    buildStats: buildStats,
    splitIntoSegments: splitIntoSegments,
    getCounters: function () {
      return lastCounters;
    }
  };

  AI.PromptOptimizer = PromptOptimizer;

})(typeof globalThis !== 'undefined' ? globalThis : window);
