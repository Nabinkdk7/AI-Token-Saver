/**
 * validationEngine.js
 * Safety validation for prompt optimizations.
 *
 * Checks that:
 *  - protected technical content survives (code blocks, inline code, JSON,
 *    configs, stack traces, logs, indented code, URLs, quotes, numbers),
 *  - constraint / negation markers survive (not, never, only, must, at least, ...),
 *  - output-format instructions and numeric limits survive,
 *  - Nepali/Devanagari characters are byte-for-byte unchanged in count,
 *  - meaningful content words are still present.
 *
 * Passing validation means these local checks passed. It is NOT a proof of
 * identical model output. Classic script - no modules. ASCII-only source.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});

  // Words that carry little task meaning for the content-word presence check.
  // Note: negations and modal/constraint markers (not, can, could, should,
  // would, will, need, important, must, never, only, ...) are intentionally
  // NOT listed here so dropping them is treated as a semantic change.
  var STOPWORDS = {
    'the': 1, 'a': 1, 'an': 1, 'is': 1, 'are': 1, 'was': 1, 'were': 1,
    'be': 1, 'been': 1, 'to': 1, 'of': 1, 'in': 1, 'on': 1, 'for': 1,
    'with': 1, 'and': 1, 'or': 1, 'but': 1, 'you': 1, 'your': 1,
    'it': 1, 'this': 1, 'that': 1, 'these': 1, 'those': 1, 'i': 1,
    'we': 1, 'they': 1, 'he': 1, 'she': 1,
    'do': 1, 'does': 1, 'did': 1,
    'have': 1, 'has': 1, 'please': 1, 'make': 1, 'get': 1, 'use': 1,
    'want': 1, 'help': 1, 'write': 1, 'create': 1, 'explain': 1,
    'code': 1, 'function': 1, 'return': 1, 'if': 1, 'then': 1, 'else': 1,
    'while': 1, 'new': 1, 'var': 1, 'const': 1, 'let': 1, 'true': 1,
    'false': 1, 'null': 1, 'import': 1, 'export': 1, 'class': 1,
    'extends': 1, 'from': 1, 'type': 1, 'string': 1, 'number': 1,
    'error': 1, 'data': 1, 'result': 1, 'output': 1, 'input': 1,
    'value': 1, 'array': 1, 'object': 1, 'text': 1,
    'prompt': 1, 'tokens': 1, 'save': 1, 'reduce': 1, 'less': 1,
    'meaning': 1, 'original': 1, 'optimized': 1, 'platform': 1,
    'mode': 1, 'auto': 1, 'manual': 1, 'both': 1, 'dark': 1, 'light': 1,
    'theme': 1, 'settings': 1, 'dashboard': 1, 'history': 1,
    'estimate': 1, 'approx': 1, 'offline': 1, 'api': 1, 'key': 1,
    'free': 1, 'account': 1, 'local': 1, 'store': 1, 'as': 1,
    // Filler words removed by the optimizer (safe to ignore in the meaning check)
    'just': 1, 'actually': 1, 'basically': 1, 'simply': 1, 'really': 1,
    'very': 1, 'quite': 1, 'too': 1, 'also': 1, 'maybe': 1, 'perhaps': 1,
    'well': 1, 'um': 1, 'uh': 1, 'uhh': 1, 'hmm': 1, 'eh': 1, 'ok': 1,
    'okay': 1, 'thanks': 1, 'btw': 1, 'fyi': 1, 'think': 1, 'feel': 1,
    'guess': 1, 'believe': 1, 'honest': 1, 'opinion': 1, 'note': 1,
    'put': 1, 'short': 1, 'summary': 1, 'tldr': 1,
    'tl': 1, 'dr': 1, 'paraphrasing': 1, 'ai': 1, 'language': 1,
    'model': 1, 'my': 1, 'suppose': 1, 'personally': 1
  };

  // Constraint and negation markers. Presence (not occurrence count) is
  // checked per distinct marker so removing an exact duplicate sentence
  // that repeats a constraint is still allowed, while losing a distinct
  // constraint type is rejected.
  var CONSTRAINT_MARKERS = [
    { id: 'not', label: 'negation "not"', re: /\bnot\b/i },
    { id: 'never', label: 'negation "never"', re: /\bnever\b/i },
    { id: 'no', label: 'negation "no"', re: /\bno\b/i },
    { id: 'must', label: 'requirement "must"', re: /\bmust\b/i },
    { id: 'only', label: 'restriction "only"', re: /\bonly\b/i },
    { id: 'except', label: 'exception "except"', re: /\bexcept\b/i },
    { id: 'without', label: 'restriction "without"', re: /\bwithout\b/i },
    { id: 'unless', label: 'condition "unless"', re: /\bunless\b/i },
    { id: 'always', label: 'rule "always"', re: /\balways\b/i },
    { id: 'cannot', label: 'restriction "cannot"', re: /\bcannot\b/i },
    { id: 'cant', label: 'restriction "can\'t"', re: /\bcan['\u2019]t\b/i },
    { id: 'do-not', label: 'negation "do not"', re: /\bdo\s+not\b/i },
    { id: 'dont', label: 'negation "don\'t"', re: /\bdon['\u2019]t\b/i },
    { id: 'should-not', label: 'negation "should not"', re: /\bshould\s+not\b/i },
    { id: 'shouldnt', label: 'negation "shouldn\'t"', re: /\bshouldn['\u2019]t\b/i },
    { id: 'at-least', label: 'minimum "at least"', re: /\bat\s+least\b/i },
    { id: 'at-most', label: 'maximum "at most"', re: /\bat\s+most\b/i },
    { id: 'before', label: 'ordering "before"', re: /\bbefore\b/i },
    { id: 'after', label: 'ordering "after"', re: /\bafter\b/i },
    { id: 'avoid', label: 'prohibition "avoid"', re: /\bavoid\b/i },
    { id: 'required', label: 'requirement "required"', re: /\brequired\b/i },
    { id: 'mandatory', label: 'requirement "mandatory"', re: /\bmandatory\b/i },
    { id: 'forbid', label: 'prohibition "forbid"', re: /\bforbid(?:den)?\b/i }
  ];

  // Format keywords (must keep surviving if present in original).
  var FORMAT_KEYWORDS = [
    'json', 'csv', 'xml', 'yaml', 'yml', 'markdown', 'md', 'table', 'tables',
    'bullet', 'bullets', 'numbered', 'schema', 'sql', 'html', 'uppercase',
    'lowercase', 'camelcase', 'snake_case', 'kebab-case'
  ];

  // Units that frequently appear in length/format limits ("under 100 words").
  var LIMIT_UNITS = ['words', 'word', 'lines', 'line', 'characters', 'character', 'sentences', 'sentence', 'paragraphs', 'paragraph', 'lists', 'list', 'items', 'points', 'steps'];

  function collectMatches(re, text) {
    if (typeof text !== 'string' || !text || !(re instanceof RegExp)) return [];
    var out = [];
    var m;
    var r = new RegExp(re.source, re.flags.indexOf('g') >= 0 ? re.flags : re.flags + 'g');
    while ((m = r.exec(text)) !== null) {
      out.push(m[0]);
      if (m[0].length === 0) r.lastIndex++;
    }
    return out;
  }

  function extractCodeBlocks(text) {
    return collectMatches(/```[\s\S]*?```/g, text);
  }

  function extractInlineCode(text) {
    return collectMatches(/`[^`\n]+`/g, text);
  }

  function extractUrls(text) {
    return collectMatches(/https?:\/\/[^\s)]+/g, text);
  }

  function extractNumbers(text) {
    var ascii = collectMatches(/\b\d+(?:\.\d+)?\b/g, text);
    var all = collectMatches(/\p{Nd}+(?:\.\p{Nd}+)?/gu, text);
    return ascii.concat(all);
  }

  function extractQuotes(text) {
    return collectMatches(/"[^"\n]*"|'[^'\n]*'/g, text);
  }

  function extractTokens(text) {
    if (typeof text !== 'string' || text.length === 0) return [];
    return text.match(/[\p{L}\p{N}]+/gu) || [];
  }

  function contentWordSet(text) {
    var set = Object.create(null);
    var tokens = extractTokens(text);
    for (var i = 0; i < tokens.length; i++) {
      // Case-insensitive membership: stripping a sentence opener or dropping a
      // differently capitalized duplicate legitimately changes capitalization.
      var lower = tokens[i].toLowerCase();
      if (STOPWORDS[lower]) continue;
      set['$' + lower] = true;
    }
    return set;
  }

  function countDevanagari(text) {
    var counts = {};
    if (typeof text !== 'string') return counts;
    var re = /\p{Script=Devanagari}/gu;
    var m;
    while ((m = re.exec(text)) !== null) {
      var ch = m[0];
      counts[ch] = (counts[ch] || 0) + 1;
    }
    return counts;
  }

  function sameCounts(a, b) {
    var ka = Object.keys(a);
    var kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (var i = 0; i < ka.length; i++) {
      if (a[ka[i]] !== b[ka[i]]) return false;
    }
    return true;
  }

  function sameSortedArrays(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function uniqueSorted(arr) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var k = '$' + arr[i];
      if (!seen[k]) { seen[k] = true; out.push(arr[i]); }
    }
    return out.sort();
  }

  function allPresentIn(haystack, needles) {
    for (var i = 0; i < needles.length; i++) {
      if (haystack.indexOf(needles[i]) === -1) return false;
    }
    return true;
  }

  function isSubsetOf(uniqueSubset, superset) {
    var set = Object.create(null);
    for (var i = 0; i < superset.length; i++) set['$' + superset[i]] = true;
    for (var j = 0; j < uniqueSubset.length; j++) {
      if (!set['$' + uniqueSubset[j]]) return false;
    }
    return true;
  }

  function groupProtectedSpans(text) {
    var groups = {};
    if (AI.ContentClassifier && typeof AI.ContentClassifier.segment === 'function') {
      var segs = AI.ContentClassifier.segment(text);
      for (var i = 0; i < segs.length; i++) {
        var s = segs[i];
        if (!s.protected) continue;
        if (!groups[s.type]) groups[s.type] = [];
        groups[s.type].push(s.value);
      }
    }
    return groups;
  }

  function hasFormatKeyword(text, kw) {
    var escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    var re = new RegExp('\\b' + escaped + '\\b', 'i');
    return re.test(text);
  }

  var ValidationEngine = {
    validate: function (original, optimized, options) {
      if (typeof original !== 'string' || typeof optimized !== 'string') {
        return { valid: false, issues: ['invalid input types'], checks: null };
      }
      options = options || {};
      var compressLogs = options.compressLogs === true || (options.settings && options.settings.compressLogs === true);
      var issues = [];
      var checkStatus = {
        protectedContent: true,
        constraints: true,
        formats: true,
        devanagari: true,
        meaning: true,
        logFields: true
      };

      if (original === optimized) {
        return { valid: true, issues: [], checks: checkStatus };
      }

      // 1. Classic protected categories (unique-set semantics allow exact
      // duplicate removal while rejecting any lost or altered value).
      var codeOk = sameSortedArrays(uniqueSorted(extractCodeBlocks(original)), uniqueSorted(extractCodeBlocks(optimized)));
      var inlineOk = sameSortedArrays(uniqueSorted(extractInlineCode(original)), uniqueSorted(extractInlineCode(optimized)));
      var urlOk = sameSortedArrays(uniqueSorted(extractUrls(original)), uniqueSorted(extractUrls(optimized)));
      var numOk = sameSortedArrays(uniqueSorted(extractNumbers(original)), uniqueSorted(extractNumbers(optimized)));
      var quoteOk = sameSortedArrays(uniqueSorted(extractQuotes(original)), uniqueSorted(extractQuotes(optimized)));

      if (!codeOk) issues.push('code blocks changed');
      if (!inlineOk) issues.push('inline code changed');
      if (!urlOk) issues.push('urls changed');
      if (!numOk) issues.push('numbers changed');
      if (!quoteOk) issues.push('quoted content changed');

      // 2. Shared classifier protected spans (JSON, configs, indented code,
      // stack traces, logs, and exact occurrences of inline/url/quote).
      var groups = groupProtectedSpans(original);
      var exactTypes = ['code', 'inline-code', 'url', 'quote', 'json', 'config', 'stack-trace'];
      var typeLabels = {
        'code': 'code / indented code segment',
        'inline-code': 'inline code segment',
        'url': 'URL segment',
        'quote': 'quoted segment',
        'json': 'JSON block',
        'config': 'technical config block',
        'stack-trace': 'stack trace'
      };
      for (var ti = 0; ti < exactTypes.length; ti++) {
        var t = exactTypes[ti];
        if (!groups[t]) continue;
        var distinct = uniqueSorted(groups[t]);
        if (!allPresentIn(optimized, distinct)) {
          issues.push(typeLabels[t] + ' changed');
          checkStatus.protectedContent = false;
        }
      }
      if (groups['error-log']) {
        var distinctLogs = uniqueSorted(groups['error-log']);
        if (compressLogs) {
          // In opt-in log compression mode, log lines may have collapsed spaces,
          // but every log line's non-whitespace content must survive in order.
          for (var li = 0; li < distinctLogs.length; li++) {
            var nonWs = distinctLogs[li].replace(/\s+/g, '');
            var optNonWs = optimized.replace(/\s+/g, '');
            if (optNonWs.indexOf(nonWs) === -1) {
              issues.push('error log content changed');
              checkStatus.protectedContent = false;
              break;
            }
          }
        } else if (!allPresentIn(optimized, distinctLogs)) {
          issues.push('error log block changed (verbatim by default)');
          checkStatus.protectedContent = false;
        }
      }
      if (!codeOk || !inlineOk || !urlOk || !quoteOk) checkStatus.protectedContent = false;
      if (!numOk) checkStatus.formats = false;

      // 3. Log fields (timestamps, error codes, file paths, line numbers, stack frames).
      if (compressLogs && AI.ContentClassifier && typeof AI.ContentClassifier.extractLogFields === 'function') {
        var lfO = AI.ContentClassifier.extractLogFields(original);
        var lfP = AI.ContentClassifier.extractLogFields(optimized);
        var fields = ['timestamps', 'errorCodes', 'filePaths', 'lineNumbers', 'stackFrames'];
        var fieldNames = {
          timestamps: 'timestamps',
          errorCodes: 'error codes',
          filePaths: 'file paths',
          lineNumbers: 'line numbers',
          stackFrames: 'stack frames'
        };
        for (var fi = 0; fi < fields.length; fi++) {
          var f = fields[fi];
          if (!isSubsetOf(uniqueSorted(lfO[f]), uniqueSorted(lfP[f]))) {
            issues.push('log ' + fieldNames[f] + ' missing or changed');
            checkStatus.logFields = false;
          }
        }
      }

      // 4. Devanagari character preservation (exact character counts).
      if (!sameCounts(countDevanagari(original), countDevanagari(optimized))) {
        issues.push('Nepali/Devanagari content changed');
        checkStatus.devanagari = false;
      }

      // 5. Constraint and negation markers.
      for (var ci = 0; ci < CONSTRAINT_MARKERS.length; ci++) {
        var cm = CONSTRAINT_MARKERS[ci];
        if (cm.re.test(original) && !cm.re.test(optimized)) {
          issues.push('constraint marker lost: ' + cm.label);
          checkStatus.constraints = false;
        }
      }

      // 6. Output format instructions and numeric length limits.
      for (var ki = 0; ki < FORMAT_KEYWORDS.length; ki++) {
        var kw = FORMAT_KEYWORDS[ki];
        if (hasFormatKeyword(original, kw) && !hasFormatKeyword(optimized, kw)) {
          issues.push('output format instruction lost: ' + kw);
          checkStatus.formats = false;
        }
      }
      if (/\d/.test(original) || /\p{Nd}/u.test(original)) {
        for (var ui = 0; ui < LIMIT_UNITS.length; ui++) {
          var unit = LIMIT_UNITS[ui];
          if (hasFormatKeyword(original, unit) && !hasFormatKeyword(optimized, unit)) {
            // Only flag limit units when tied to a numeric quantity in original
            // or clearly a count/format noun (avoid generic prose false positives).
            var unitRe = new RegExp('\\d\\s*' + unit + '\\b|' + unit + '\\s*(?:limit|max|count)', 'i');
            if (unitRe.test(original)) {
              issues.push('output length/count instruction lost: ' + unit);
              checkStatus.formats = false;
            }
          }
        }
      }

      // 7. Meaning preservation: every meaningful word from the original
      // must still be present in the optimized version.
      var origWords = contentWordSet(original);
      var optWords = contentWordSet(optimized);
      var missing = [];
      var keys = Object.keys(origWords);
      for (var i = 0; i < keys.length; i++) {
        var w = keys[i].slice(1);
        if (!optWords['$' + w] && missing.length < 10) {
          missing.push(w);
        }
      }
      if (missing.length > 0) {
        issues.push('missing content words: ' + missing.join(', '));
        checkStatus.meaning = false;
      }

      return {
        valid: issues.length === 0,
        issues: issues,
        checks: checkStatus,
        disclaimer: 'Local heuristic validation of preserved constraints, format, and protected spans; not a guarantee of identical model output.'
      };
    }
  };

  AI.ValidationEngine = ValidationEngine;

})(typeof globalThis !== 'undefined' ? globalThis : window);
