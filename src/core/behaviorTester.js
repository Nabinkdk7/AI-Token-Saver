/**
 * behaviorTester.js
 * Local pre-send behavior checks, a controlled same-model / same-settings
 * manual test protocol, and optional pasted-response comparison.
 *
 * Honesty rules:
 *  - Never calls a model or network API.
 *  - Different prompts can yield different responses (and the same prompt can
 *    yield different responses on different runs).
 *  - Response similarity never proves identical model behavior.
 *
 * Classic script - no modules. ASCII-only source.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});

  var DISCLAIMER = 'Behavior testing disclaimer: different prompts can yield different responses, and even identical prompts can produce varied outputs due to sampling and model updates. Local checks and response-similarity scores are heuristic aids only - they never prove identical model behavior.';

  var FORMAT_TERMS = [
    'json', 'csv', 'xml', 'yaml', 'markdown', 'table', 'table format', 'bullet',
    'bullets', 'bullet points', 'numbered list', 'numbered', 'schema', 'sql',
    'html', 'uppercase', 'lowercase', 'camelcase', 'snake_case', 'kebab-case'
  ];

  var CONSTRAINT_WORDS = [
    'not', 'never', 'no', 'must', 'only', 'except', 'without', 'unless',
    'always', 'cannot', "can't", 'at least', 'at most', 'before', 'after',
    'avoid', 'required', 'mandatory'
  ];

  var STOP = {
    the: 1, a: 1, an: 1, and: 1, or: 1, to: 1, of: 1, in: 1, on: 1, for: 1,
    with: 1, is: 1, are: 1, be: 1, it: 1, this: 1, that: 1, you: 1, your: 1,
    please: 1, just: 1, write: 1, make: 1, do: 1, as: 1, by: 1, from: 1, at: 1,
    into: 1, using: 1, use: 1
  };

  function escapeRegex(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function unique(arr) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var k = '$' + arr[i];
      if (!seen[k]) { seen[k] = true; out.push(arr[i]); }
    }
    return out;
  }

  function matchAll(re, text) {
    if (typeof text !== 'string' || !text) return [];
    var r = new RegExp(re.source, re.flags.indexOf('g') >= 0 ? re.flags : re.flags + 'g');
    var out = [];
    var m;
    while ((m = r.exec(text)) !== null) {
      out.push(m[0]);
      if (!m[0]) r.lastIndex++;
    }
    return out;
  }

  function missingInSet(origItems, optText, useSubstring) {
    var items = unique(origItems);
    var missing = [];
    for (var i = 0; i < items.length; i++) {
      var present = useSubstring
        ? optText.indexOf(items[i]) !== -1
        : new RegExp('\\b' + escapeRegex(items[i]) + '\\b', 'i').test(optText);
      if (!present) missing.push(items[i]);
    }
    return missing;
  }

  function extractRequirements(text) {
    text = typeof text === 'string' ? text : '';
    var formats = [];
    for (var i = 0; i < FORMAT_TERMS.length; i++) {
      if (new RegExp('\\b' + escapeRegex(FORMAT_TERMS[i]) + '\\b', 'i').test(text)) formats.push(FORMAT_TERMS[i]);
    }
    var constraints = [];
    for (var c = 0; c < CONSTRAINT_WORDS.length; c++) {
      if (new RegExp('\\b' + escapeRegex(CONSTRAINT_WORDS[c]) + '\\b', 'i').test(text)) constraints.push(CONSTRAINT_WORDS[c]);
    }
    var limits = matchAll(/\b(?:under|max(?:imum)?|at most|at least|no more than|up to|limit of|within)\s+\d+(?:\s*(?:words?|lines?|characters?|items?|points?|steps?|sentences?|paragraphs?))?\b/gi, text);
    // Technical terms: acronyms (2+ uppercase letters/digits), PascalCase/camelCase identifiers with digits or length >= 3.
    var acronyms = matchAll(/\b[A-Z][A-Z0-9_]{1,15}\b/g, text).filter(function (t) {
      return !/^(I|A|OK|TODO|NOTE|WARN|INFO|ERROR)$/.test(t);
    });
    var techIdentifiers = matchAll(/\b(?:[A-Z][a-z0-9]+[A-Z]\w*|[a-z]+[A-Z]\w*|[A-Za-z_][\w-]*\d[\w-]*)\b/g, text);
    var numbers = unique(matchAll(/\p{Nd}+(?:\.\p{Nd}+)?/gu, text));
    var urls = unique(matchAll(/https?:\/\/[^\s)]+/g, text));
    var codeBlocks = unique(matchAll(/```[\s\S]*?```/g, text));
    var inlineCode = unique(matchAll(/`[^`\n]+`/g, text));

    var logFields = AI.ContentClassifier && typeof AI.ContentClassifier.extractLogFields === 'function'
      ? AI.ContentClassifier.extractLogFields(text)
      : { timestamps: [], errorCodes: [], filePaths: [], lineNumbers: [], stackFrames: [] };

    return {
      formats: unique(formats),
      constraints: unique(constraints),
      limits: unique(limits),
      technicalTerms: unique(acronyms.concat(techIdentifiers)),
      numbers: numbers,
      urls: urls,
      codeBlocks: codeBlocks,
      inlineCode: inlineCode,
      logFields: logFields
    };
  }

  function runLocalChecks(original, optimized, options) {
    original = typeof original === 'string' ? original : '';
    optimized = typeof optimized === 'string' ? optimized : '';
    var req = extractRequirements(original);
    var checks = [];

    function add(id, label, passed, detail, missing) {
      checks.push({
        id: id,
        label: label,
        passed: !!passed,
        detail: detail || '',
        missing: missing || []
      });
    }

    // 1. Validation engine verdict (comprehensive constraints + protected + words).
    var validation = AI.ValidationEngine && typeof AI.ValidationEngine.validate === 'function'
      ? AI.ValidationEngine.validate(original, optimized, options)
      : { valid: original === optimized, issues: original === optimized ? [] : ['validation engine unavailable'] };
    add('safety-validation', 'Overall safety validation',
      validation.valid,
      validation.valid ? 'ValidationEngine checks passed.' : ('Issues: ' + (validation.issues || []).join('; ')),
      validation.issues || []);

    // 2. Preserved constraints / requirements markers.
    var missingConstraints = [];
    for (var c = 0; c < req.constraints.length; c++) {
      var cw = req.constraints[c];
      var re = new RegExp('\\b' + escapeRegex(cw) + '\\b', 'i');
      if (re.test(original) && !re.test(optimized)) missingConstraints.push(cw);
    }
    add('constraints', 'Constraints & negations preserved',
      missingConstraints.length === 0,
      req.constraints.length === 0 ? 'No explicit constraint markers detected in original.' : (missingConstraints.length ? 'Missing constraint markers.' : 'All detected constraint markers still present (' + req.constraints.length + ').'),
      missingConstraints);

    // 3. Output format instructions and numeric limits.
    var missingFormats = missingInSet(req.formats, optimized, false);
    var missingLimits = missingInSet(req.limits, optimized, true);
    // Also check that each original number tied to a format word survives with its unit.
    var numRe = /\b(\d+)\s*(words?|lines?|characters?|bullet\s+points?|bullets?|points?|steps?|items?|paragraphs?|sentences?)\b/gi;
    var mLimit;
    while ((mLimit = numRe.exec(original)) !== null) {
      var pairRe = new RegExp('\\b' + mLimit[1] + '\\s+' + escapeRegex(mLimit[2]) + '\\b', 'i');
      if (!pairRe.test(optimized)) missingLimits.push(mLimit[0]);
    }
    add('output-format', 'Output format instructions & limits',
      missingFormats.length === 0 && missingLimits.length === 0,
      (req.formats.length || req.limits.length) ? 'Format keywords checked: ' + req.formats.join(', ') : 'No explicit format keywords detected.',
      unique(missingFormats.concat(missingLimits)));

    // 4. Technical context (URLs, numbers, technical terms, identifiers).
    var missingUrls = missingInSet(req.urls, optimized, true);
    var missingNums = missingInSet(req.numbers, optimized, true);
    var missingTech = missingInSet(req.technicalTerms, optimized, false);
    add('technical-context', 'Technical terms, URLs & numbers',
      missingUrls.length === 0 && missingNums.length === 0 && missingTech.length === 0,
      'Checked ' + req.technicalTerms.length + ' technical terms/identifiers, ' + req.urls.length + ' URLs, ' + req.numbers.length + ' distinct numbers.',
      unique(missingUrls.concat(missingNums, missingTech)));

    // 5. Code blocks and inline code.
    var missingCode = missingInSet(req.codeBlocks.concat(req.inlineCode), optimized, true);
    add('code', 'Code blocks & inline code verbatim',
      missingCode.length === 0,
      req.codeBlocks.length || req.inlineCode.length ? (req.codeBlocks.length + ' fenced block(s), ' + req.inlineCode.length + ' inline snippet(s) checked verbatim.') : 'No code blocks detected.',
      missingCode.map(function (s) { return s.length > 60 ? s.slice(0, 57) + '...' : s; }));

    // 6. Error-log integrity (timestamps, error codes, paths, line numbers, stack frames).
    var lf = req.logFields;
    var lfTotal = lf.timestamps.length + lf.errorCodes.length + lf.filePaths.length + lf.lineNumbers.length + lf.stackFrames.length;
    var missingLog = [];
    if (lfTotal > 0 && AI.ContentClassifier && typeof AI.ContentClassifier.extractLogFields === 'function') {
      var outLf = AI.ContentClassifier.extractLogFields(optimized);
      var pairs = [['timestamps', lf.timestamps, outLf.timestamps], ['error codes', lf.errorCodes, outLf.errorCodes], ['file paths', lf.filePaths, outLf.filePaths], ['line references', lf.lineNumbers, outLf.lineNumbers], ['stack frames', lf.stackFrames, outLf.stackFrames]];
      for (var p = 0; p < pairs.length; p++) {
        var miss = missingInSet(pairs[p][1], ' ' + pairs[p][2].join(' ') + ' ', true);
        for (var mm = 0; mm < miss.length; mm++) missingLog.push(pairs[p][0] + ': ' + miss[mm]);
      }
    }
    add('log-integrity', 'Error-log fields (timestamps, codes, paths, line numbers)',
      missingLog.length === 0,
      lfTotal > 0 ? ('Checked ' + lf.timestamps.length + ' timestamp(s), ' + lf.errorCodes.length + ' error code(s), ' + lf.filePaths.length + ' path(s), ' + lf.lineNumbers.length + ' line ref(s), ' + lf.stackFrames.length + ' frame(s).') : 'No log fields detected in prompt.',
      missingLog);

    // 7. Protected spans from shared classifier (JSON, configs, stack traces).
    var protectedExtraMissing = [];
    if (AI.ContentClassifier && typeof AI.ContentClassifier.segment === 'function') {
      var segs = AI.ContentClassifier.segment(original);
      for (var s = 0; s < segs.length; s++) {
        var seg = segs[s];
        if (!seg.protected) continue;
        if (seg.type === 'json' || seg.type === 'config' || seg.type === 'stack-trace') {
          if (optimized.indexOf(seg.value) === -1) protectedExtraMissing.push(seg.type);
        }
      }
    }
    add('technical-blocks', 'JSON / config / stack-trace blocks verbatim',
      protectedExtraMissing.length === 0,
      protectedExtraMissing.length ? 'Some technical blocks were altered.' : 'All detected JSON, config and stack-trace blocks are verbatim (or none present).',
      unique(protectedExtraMissing));

    var passedCount = 0;
    for (var i = 0; i < checks.length; i++) if (checks[i].passed) passedCount++;
    var score = checks.length ? Math.round((passedCount / checks.length) * 100) : 100;

    return {
      passed: passedCount === checks.length,
      passedCount: passedCount,
      totalChecks: checks.length,
      score: score,
      checks: checks,
      requirements: req,
      validation: validation,
      isLocalOnly: true,
      disclaimer: DISCLAIMER
    };
  }

  function buildProtocol(originalPrompt, optimizedPrompt, options) {
    options = options || {};
    var settings = {
      model: options.model || 'Select the exact same model name and version on both runs (e.g. same dated snapshot).',
      temperature: options.temperature !== undefined ? options.temperature : 0,
      top_p: options.top_p !== undefined ? options.top_p : 1,
      maxTokens: options.maxTokens !== undefined ? options.maxTokens : 'Same max output tokens on both runs',
      seed: options.seed !== undefined ? options.seed : 'Use the same fixed seed if the platform exposes one; otherwise note that seed is unavailable',
      systemPrompt: options.systemPrompt !== undefined ? options.systemPrompt : 'Keep the system prompt / custom instructions identical (leave empty on both if you do not use one)',
      tools: 'Disable browsing/tools/plugins/memory on both runs, or keep the exact same tools enabled on both'
    };

    var steps = [
      'Start two fresh chat sessions on the same platform and account (clear conversation history or use temporary/incognito chat so prior context does not leak).',
      'Set identical model/version, temperature, top_p, max output tokens, system prompt, and seed (if available) for both runs.',
      'Run A: send the ORIGINAL prompt unchanged in session A.',
      'Run B: send the OPTIMIZED prompt in session B (do not edit it further).',
      'Repeat both runs 2-3 times if possible - single runs can differ purely by chance.',
      'Compare both responses against the task constraints and output format, then paste responses A and B below for local heuristic comparison.'
    ];

    var protocol = {
      title: 'Controlled before/after behavior test protocol',
      sameModel: true,
      sameSettings: true,
      originalPrompt: typeof originalPrompt === 'string' ? originalPrompt : '',
      optimizedPrompt: typeof optimizedPrompt === 'string' ? optimizedPrompt : '',
      recommendedSettings: settings,
      settings: settings,
      steps: steps,
      evaluationCriteria: [
        'Task outcome: does the response accomplish the same task?',
        'Constraints: are negations, limits ("only", "at least"), and exclusions respected in both?',
        'Output format: same format (JSON keys, bullet count, table columns, length limits)?',
        'Technical accuracy: same code/API usage, paths, URLs and numbers without new errors?',
        'Factual consistency: no new omissions or hallucinated facts introduced by shortening?'
      ],
      limitations: [
        'Different prompts can yield different responses even when semantically close.',
        'The same prompt can yield different responses across runs because of model sampling.',
        'Temperature 0 and fixed seeds reduce variation but do not guarantee bit-identical outputs on hosted models.',
        'A single pair of responses cannot prove two prompts are behaviorally equivalent.'
      ],
      disclaimer: DISCLAIMER
    };
    return protocol;
  }

  function formatProtocolText(protocol) {
    protocol = protocol || buildProtocol('', '');
    var s = protocol.settings || protocol.recommendedSettings;
    var lines = [];
    lines.push(protocol.title);
    lines.push('============================================');
    lines.push('Settings to keep IDENTICAL on both runs:');
    lines.push('- Model: ' + s.model);
    lines.push('- Temperature: ' + s.temperature);
    lines.push('- top_p: ' + s.top_p);
    lines.push('- Max output tokens: ' + s.maxTokens);
    lines.push('- Seed: ' + s.seed);
    lines.push('- System prompt: ' + s.systemPrompt);
    lines.push('- Tools/memory: ' + s.tools);
    lines.push('');
    lines.push('Steps:');
    for (var i = 0; i < protocol.steps.length; i++) {
      lines.push((i + 1) + '. ' + protocol.steps[i]);
    }
    lines.push('');
    lines.push('What to compare:');
    for (var j = 0; j < protocol.evaluationCriteria.length; j++) {
      lines.push('- ' + protocol.evaluationCriteria[j]);
    }
    lines.push('');
    lines.push('Limitations:');
    for (var k = 0; k < protocol.limitations.length; k++) {
      lines.push('- ' + protocol.limitations[k]);
    }
    lines.push('');
    lines.push(protocol.disclaimer);
    return lines.join('\n');
  }

  function tokenizeWords(text) {
    var words = matchAll(/[\p{L}\p{N}_]{2,}/gu, String(text || '').toLowerCase());
    var out = [];
    for (var i = 0; i < words.length; i++) {
      if (!STOP[words[i]]) out.push(words[i]);
    }
    return unique(out);
  }

  function formatSignature(text) {
    text = String(text || '');
    var trimmed = text.replace(/^\s+/, '');
    var isJson = false;
    try {
      if (trimmed.charAt(0) === '{' || trimmed.charAt(0) === '[') {
        var parsed = JSON.parse(trimmed);
        isJson = parsed !== null && typeof parsed === 'object';
      }
    } catch (e) { isJson = false; }

    var bullets = matchAll(/^\s*(?:[-*+]|\d+[.)])\s+/gm, text).length;
    var hasTable = /\|.*\|/.test(text) && /\n\s*\|?[\s:-]+\|[\s|:-]*/.test(text);
    var hasCode = /```/.test(text);
    var lines = text ? text.split(/\n/).length : 0;
    var words = matchAll(/[\p{L}\p{N}]+/gu, text).length;
    var headings = matchAll(/^\s{0,3}#{1,6}\s+.+$/gm, text).length;
    return {
      isJson: isJson,
      bullets: bullets,
      hasTable: hasTable,
      hasCodeFence: hasCode,
      headings: headings,
      lines: lines,
      words: words
    };
  }

  function compareResponses(originalPrompt, optimizedPrompt, responseA, responseB, options) {
    options = options || {};
    var base = {
      compared: false,
      identicalBehaviorProven: false,
      neverProvesEquivalence: true,
      disclaimer: DISCLAIMER
    };

    if (typeof responseA !== 'string' || typeof responseB !== 'string' || !responseA.trim() || !responseB.trim()) {
      base.reason = 'Paste both response A (original prompt) and response B (optimized prompt) before comparing.';
      return base;
    }

    var wordsA = tokenizeWords(responseA);
    var wordsB = tokenizeWords(responseB);
    var setB = Object.create(null);
    for (var i = 0; i < wordsB.length; i++) setB['$' + wordsB[i]] = true;
    var shared = [];
    var onlyA = [];
    for (var j = 0; j < wordsA.length; j++) {
      if (setB['$' + wordsA[j]]) shared.push(wordsA[j]);
      else onlyA.push(wordsA[j]);
    }
    var setA = Object.create(null);
    for (var k = 0; k < wordsA.length; k++) setA['$' + wordsA[k]] = true;
    var onlyB = [];
    for (var m = 0; m < wordsB.length; m++) if (!setA['$' + wordsB[m]]) onlyB.push(wordsB[m]);

    var unionCount = unique(wordsA.concat(wordsB)).length;
    var jaccard = unionCount > 0 ? shared.length / unionCount : 0;
    var simPercent = Math.round(jaccard * 1000) / 10;

    var fmtA = formatSignature(responseA);
    var fmtB = formatSignature(responseB);
    var fmtNotes = [];
    if (fmtA.isJson !== fmtB.isJson) fmtNotes.push('One response is valid JSON and the other is not.');
    if (Math.abs(fmtA.bullets - fmtB.bullets) > Math.max(2, Math.floor(fmtA.bullets * 0.4))) {
      fmtNotes.push('Bullet/item count differs noticeably (' + fmtA.bullets + ' vs ' + fmtB.bullets + ').');
    }
    if (fmtA.hasTable !== fmtB.hasTable) fmtNotes.push('Table structure present in only one response.');
    if (fmtA.hasCodeFence !== fmtB.hasCodeFence) fmtNotes.push('Code block present in only one response.');
    var maxWords = Math.max(fmtA.words, fmtB.words, 1);
    var lenRatio = Math.round((Math.min(fmtA.words, fmtB.words) / maxWords) * 100) / 100;

    var numsA = unique(matchAll(/\p{Nd}+(?:\.\p{Nd}+)?/gu, responseA));
    var numsB = unique(matchAll(/\p{Nd}+(?:\.\p{Nd}+)?/gu, responseB));
    var sharedNums = numsA.filter(function (n) { return numsB.indexOf(n) !== -1; });
    var onlyNumsA = numsA.filter(function (n) { return numsB.indexOf(n) === -1; });

    // Prompt-specific requirement checks on each response (format keywords only).
    var reqA = extractRequirements(originalPrompt);
    var reqB = extractRequirements(optimizedPrompt);
    var promptFormatA = reqA.formats.filter(function (f) { return f !== 'md'; }).filter(function (f) {
      return new RegExp('\\b' + escapeRegex(f.replace(/s$/, '')) + 's?\\b', 'i').test(responseA);
    });
    var promptFormatB = reqB.formats.filter(function (f) { return f !== 'md'; }).filter(function (f) {
      return new RegExp('\\b' + escapeRegex(f.replace(/s$/, '')) + 's?\\b', 'i').test(responseB);
    });

    var notes = [];
    if (simPercent >= 80) notes.push('Responses share most vocabulary (' + simPercent + '% token-set Jaccard similarity).');
    else if (simPercent >= 50) notes.push('Responses overlap moderately in wording (' + simPercent + '% vocabulary overlap); review content manually.');
    else notes.push('Responses diverge substantially in wording (' + simPercent + '% vocabulary overlap).');

    if (lenRatio < 0.6) notes.push('Response lengths differ substantially (length ratio ' + lenRatio + ').');
    for (var fn = 0; fn < fmtNotes.length; fn++) notes.push(fmtNotes[fn]);
    if (onlyNumsA.length) notes.push('Numbers appearing only in response A (not B): ' + onlyNumsA.slice(0, 10).join(', '));
    if (reqA.constraints.length) notes.push('Original constraints to verify manually in BOTH responses: ' + reqA.constraints.join(', '));

    var verdict = 'different';
    if (simPercent >= 80 && fmtNotes.length === 0 && lenRatio >= 0.7) verdict = 'similar-wording-only';
    else if (simPercent >= 50 && lenRatio >= 0.5) verdict = 'partially-similar';

    return {
      compared: true,
      originalPrompt: typeof originalPrompt === 'string' ? originalPrompt : '',
      optimizedPrompt: typeof optimizedPrompt === 'string' ? optimizedPrompt : '',
      similarityPercent: simPercent,
      jaccard: Math.round(jaccard * 1000) / 1000,
      lengthRatio: lenRatio,
      wordsA: fmtA.words,
      wordsB: fmtB.words,
      formatA: fmtA,
      formatB: fmtB,
      formatNotes: fmtNotes,
      sharedTerms: shared.slice(0, 40),
      termsOnlyInResponseA: onlyA.slice(0, 25),
      termsOnlyInResponseB: onlyB.slice(0, 25),
      sharedNumbers: sharedNums,
      numbersOnlyInResponseA: onlyNumsA,
      responseFormatMentions: { responseA: promptFormatA, responseB: promptFormatB },
      verdict: verdict,
      verdictLabel: verdict === 'similar-wording-only'
        ? 'Similar wording & structure (does NOT prove identical model behavior)'
        : (verdict === 'partially-similar' ? 'Partially similar - review differences manually' : 'Noticeably different responses - review whether constraints/format still match'),
      notes: notes,
      identicalBehaviorProven: false,
      neverProvesEquivalence: true,
      isLocalOnly: true,
      disclaimer: DISCLAIMER
    };
  }

  AI.BehaviorTester = {
    DISCLAIMER: DISCLAIMER,
    runLocalChecks: runLocalChecks,
    extractRequirements: extractRequirements,
    buildProtocol: buildProtocol,
    formatProtocolText: formatProtocolText,
    compareResponses: compareResponses
  };

})(typeof globalThis !== 'undefined' ? globalThis : window);
