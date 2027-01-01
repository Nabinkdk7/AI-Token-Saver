/**
 * contentClassifier.js
 * Local content classification and technical-span protection.
 *
 * Classifies prompt content into technical categories (code, inline code,
 * JSON, stack traces, error logs, technical configs, URLs, quotes) vs prose.
 * Used by PromptOptimizer and ValidationEngine so technical content is kept
 * verbatim by default, and optional log compression only touches whitespace
 * outside quotes on plain log lines (never timestamps, error codes, paths,
 * line numbers or debugging tokens).
 *
 * Offline heuristics only. Classic script - no modules. ASCII-only source.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});

  var FENCED_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
  var INLINE_CODE_RE = /`[^`\n]+`/g;
  var URL_RE = /https?:\/\/[^\s)]+/g;
  var QUOTE_RE = /"[^"\n]*"|'[^'\n]*'/g;

  var TIMESTAMP_RES = [
    /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g,
    /\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g,
    /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\b/g,
    /\b\d{2}\/\w{3}\/\d{4}:\d{2}:\d{2}:\d{2}\b/g,
    /\b1[67]\d{8}(?:\.\d+)?\b/g
  ];

  var KNOWN_ERRNOS = {
    ECONNREFUSED: 1, ECONNRESET: 1, ENOTFOUND: 1, ETIMEDOUT: 1, EACCES: 1,
    EPERM: 1, EPIPE: 1, EINVAL: 1, ENOENT: 1, ENOMEM: 1, EEXIST: 1,
    ENOSPC: 1, EADDRINUSE: 1, EADDRNOTAVAIL: 1, EAI_AGAIN: 1, ECONNABORTED: 1,
    EHOSTUNREACH: 1, ENETUNREACH: 1, EMFILE: 1, ENFILE: 1, EBUSY: 1, EIO: 1,
    EROFS: 1, ENODEV: 1, ENOTDIR: 1, EISDIR: 1, EFBIG: 1, ENAMETOOLONG: 1,
    ERANGE: 1, EAGAIN: 1, EWOULDBLOCK: 1, EINTR: 1, ECHILD: 1, EDEADLK: 1,
    EDQUOT: 1, ESTALE: 1, EILSEQ: 1, ENODATA: 1, EPROTO: 1, EBADMSG: 1
  };

  var LEVEL_BRACKET_RE = /^\s*(?:\[[^\]\n]{1,40}\]\s*)*\[(ERROR|WARN|WARNING|INFO|DEBUG|TRACE|FATAL|CRITICAL)\]/i;
  var LEVEL_UPPER_START_RE = /^\s*(?:\[[^\]\n]{1,40}\]\s*)*(?:(?:\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}\S*|\d{2}:\d{2}:\d{2})\s+)?(ERROR|WARN|WARNING|INFO|DEBUG|TRACE|FATAL|CRITICAL)(?=\s*[:\-=]|\s+\S|$)/;
  var LEVEL_COLON_RE = /^\s*(?:\[[^\]\n]{1,40}\]\s*)*(?:\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}\S*\s+)?(error|warn|warning|info|debug|trace|fatal|critical)\s*:/i;
  var TS_START_RE = /^\s*\[?(?:\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}|\d{2}:\d{2}:\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}|\d{2}\/\w{3}\/\d{4}:\d{2}:\d{2}:\d{2})/;

  var STACK_FRAME_RES = [
    /^\s*at\s+(?:async\s+)?\S+.*\(?[^\s()]+:\d+:\d+\)?\s*$/,
    /^\s*at\s+(?:async\s+)?\(?[^\s()]+:\d+:\d+\)?\s*$/,
    /^\s*File\s+"[^"]+",\s+line\s+\d+/,
    /^\s*#\d+\s+(?:0x[0-9a-fA-F]+|in\s)/,
    /^\s*\.\.\.\s+\d+\s+(?:more|common frames omitted)\s*$/
  ];

  var TRACE_HEADER_RE = /^\s*(?:Traceback \(most recent call last\):|Caused by:.*|Exception in thread .*|thread '.*' panicked.*)\s*$/;

  var EXCEPTION_LINE_RE = /^\s*(?:[\w$]+\.)*[A-Za-z_$][\w$]*(?:Error|Exception|Panic|Fault|Warning|Exit)(?::\s*.*)?\s*$/;

  var PYTHON_FILE_LINE_RE = /^\s*File\s+"[^"]+",\s+line\s+\d+/;

  function uniqueSorted(arr) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var k = '$' + arr[i];
      if (!seen[k]) { seen[k] = true; out.push(arr[i]); }
    }
    return out.sort();
  }

  function collectMatches(re, text) {
    if (typeof text !== 'string' || !text) return [];
    var out = [];
    var r = new RegExp(re.source, re.flags.indexOf('g') >= 0 ? re.flags : re.flags + 'g');
    var m;
    while ((m = r.exec(text)) !== null) {
      out.push(m[0]);
      if (m[0].length === 0) r.lastIndex++;
    }
    return out;
  }

  function extractTimestamps(text) {
    if (typeof text !== 'string') return [];
    var out = [];
    for (var i = 0; i < TIMESTAMP_RES.length; i++) {
      var ms = collectMatches(TIMESTAMP_RES[i], text);
      for (var j = 0; j < ms.length; j++) out.push(ms[j]);
    }
    return uniqueSorted(out);
  }

  function extractErrorCodes(text) {
    if (typeof text !== 'string' || !text) return [];
    var out = [];
    var re = /\b[A-Z][A-Z0-9_]{2,24}\b/g;
    var m;
    while ((m = re.exec(text)) !== null) {
      var tok = m[0];
      if (KNOWN_ERRNOS[tok] || /^ERR_[A-Z0-9_]+$/.test(tok)) out.push(tok);
    }
    var patterns = [
      /\b[A-Z]{2,5}-\d{3,5}\b/g,
      /\b0x[0-9A-Fa-f]{6,8}\b/g,
      /\bSQLSTATE\[[0-9A-Z]{5}\]/g,
      /\bSQLSTATE[:\s]+[0-9A-Z]{5}\b/g,
      /\bHTTP\/\d(?:\.\d)?\s+[1-5]\d{2}\b/g,
      /\b[45]\d{2}\s+(?:Internal Server Error|Not Found|Bad Gateway|Service Unavailable|Forbidden|Unauthorized|Too Many Requests)\b/g
    ];
    for (var p = 0; p < patterns.length; p++) {
      var ms = collectMatches(patterns[p], text);
      for (var k = 0; k < ms.length; k++) out.push(ms[k]);
    }
    return uniqueSorted(out);
  }

  function extractFilePaths(text) {
    if (typeof text !== 'string' || !text) return [];
    var out = [];
    var res = [
      /\b[A-Za-z]:\\[^\s"'<>|*?]+/g,
      /(?:^|[\s("'=\[])((?:\/|\.{1,2}\/)[^\s"'<>)\]]+)/g,
      /(?:^|[\s("'=\[])([\w.-]+(?:\/[\w.-]+)+\.[A-Za-z0-9]{1,10})(?=$|[\s:)\],;'"!])/g
    ];
    for (var i = 0; i < res.length; i++) {
      var r = new RegExp(res[i].source, 'g');
      var m;
      while ((m = r.exec(text)) !== null) {
        var val = m[1] !== undefined ? m[1] : m[0];
        // Strip trailing punctuation commonly adjacent to paths in prose.
        val = val.replace(/[.,;:]+$/, function (trail) {
          // Keep .log / .js style extensions intact (only strip a lone trailing dot).
          return trail.length > 1 ? trail.slice(0, -1) : '';
        });
        if (val && val !== '/' && val !== './' && val !== '../') out.push(val);
        if (m[0].length === 0) r.lastIndex++;
      }
    }
    return uniqueSorted(out);
  }

  // Returns contextual line-reference keys such as "ref:src/a.js:42:5" or
  // "line:42" so timestamps like 12:30:45 are never mistaken for line numbers.
  function extractLineRefs(text) {
    if (typeof text !== 'string' || !text) return [];
    var out = [];
    var refRe = /([A-Za-z]:\\[^\s:"'<>|]+|[^\s:"'<>|()]+[\\/][^\s:"'<>|()]+|[^\s:"'<>|()/]+\.[A-Za-z]{1,10}):(\d+)(?::(\d+))?/g;
    var m;
    while ((m = refRe.exec(text)) !== null) {
      var key = 'ref:' + m[1] + ':' + m[2] + (m[3] ? ':' + m[3] : '');
      out.push(key);
    }
    var lineRe = /\bline\s+(\d+)\b/gi;
    while ((m = lineRe.exec(text)) !== null) {
      out.push('line:' + m[1]);
    }
    return uniqueSorted(out);
  }

  function isStackFrame(line) {
    if (typeof line !== 'string') return false;
    for (var i = 0; i < STACK_FRAME_RES.length; i++) {
      if (STACK_FRAME_RES[i].test(line)) return true;
    }
    return false;
  }

  function isTraceHeader(line) {
    return typeof line === 'string' && TRACE_HEADER_RE.test(line);
  }

  function isExceptionLine(line) {
    return typeof line === 'string' && EXCEPTION_LINE_RE.test(line);
  }

  function isCaretLine(line) {
    return typeof line === 'string' && /^\s*[\^~]+\s*$/.test(line) && line.indexOf('^') !== -1;
  }

  function isConfigLine(line) {
    if (typeof line !== 'string') return false;
    if (/^\s*#/.test(line) && line.trim().length > 1) return false;
    if (/^\s*\[[\w.-]+\]\s*$/.test(line)) return true;
    if (/^\s*[A-Z_][A-Z0-9_]*=[^\s#]+\s*(?:#.*)?$/.test(line)) return true;
    if (/^\s*[A-Za-z_][\w.-]*=[^\s#]+\s*$/.test(line)) return true;
    // YAML-like scalar mapping (value is number/bool/null, quoted, or a single short token).
    if (/^\s*[A-Za-z_][\w.-]*:\s+(?:-?\d+(?:\.\d+)?|true|false|null|yes|no|on|off|"[^"]*"|'[^']*'|[^\s:;"'`.,!?]{1,30})\s*$/.test(line)) {
      var key = line.replace(/^\s+/, '').split(':')[0].toLowerCase();
      var proseKeys = { note: 1, tip: 1, warning: 1, caution: 1, important: 1, remember: 1, summary: 1, example: 1, question: 1, answer: 1, ps: 1 };
      if (!proseKeys[key]) return true;
    }
    return false;
  }

  function classifyLine(line) {
    line = typeof line === 'string' ? line : '';
    var frame = isStackFrame(line);
    var traceHdr = isTraceHeader(line);
    var excLine = isExceptionLine(line);
    var timestamps = extractTimestamps(line);
    var errorCodes = extractErrorCodes(line);
    var level = null;
    var mBr = LEVEL_BRACKET_RE.exec(line);
    var mUp = LEVEL_UPPER_START_RE.exec(line);
    var mCo = LEVEL_COLON_RE.exec(line);
    if (mBr) level = mBr[1].toUpperCase();
    else if (mUp) level = mUp[1].toUpperCase();
    else if (mCo) level = mCo[1].toUpperCase();
    var tsAtStart = TS_START_RE.test(line);
    var isLog = !frame && !traceHdr && (
      (timestamps.length > 0 && (level !== null || tsAtStart)) ||
      level !== null
    );
    var indentedCode = /^(?: {4,}|\t+)/.test(line) && /\S/.test(line);
    return {
      isStackFrame: frame,
      isTraceHeader: traceHdr,
      isExceptionLine: excLine,
      isLog: isLog,
      hasTimestamp: timestamps.length > 0,
      level: level,
      errorCodes: errorCodes,
      timestamps: timestamps,
      isConfig: isConfigLine(line),
      isIndentedCode: indentedCode,
      compressible: isLog && !frame && !traceHdr && !excLine && !isCaretLine(line)
    };
  }

  function extractLogFields(text) {
    if (typeof text !== 'string' || !text) {
      return { timestamps: [], errorCodes: [], filePaths: [], lineNumbers: [], stackFrames: [] };
    }
    var frames = collectMatches(/^\s*at\s+[^\n]+$/gm, text).map(function (s) { return s.replace(/^\s+|\s+$/g, ''); });
    var pyFrames = collectMatches(/^\s*File\s+"[^"]+",\s+line\s+\d+[^\n]*$/gm, text).map(function (s) { return s.replace(/^\s+|\s+$/g, ''); });
    return {
      timestamps: extractTimestamps(text),
      errorCodes: extractErrorCodes(text),
      filePaths: extractFilePaths(text),
      lineNumbers: extractLineRefs(text),
      stackFrames: uniqueSorted(frames.concat(pyFrames))
    };
  }

  // Compress ONE non-stack log line: collapse runs of spaces/tabs outside
  // quotes (keeping leading indentation) and trim trailing spaces/tabs.
  // Every non-whitespace character and quoted character is preserved exactly.
  function compressLogLine(line) {
    if (typeof line !== 'string') return line;
    var out = '';
    var inSingle = false;
    var inDouble = false;
    var escaped = false;
    var i = 0;
    var started = false;
    while (i < line.length) {
      var ch = line.charAt(i);
      if (escaped) {
        out += ch;
        escaped = false;
        started = true;
        i++;
        continue;
      }
      if ((inSingle || inDouble) && ch === '\\') {
        out += ch;
        escaped = true;
        started = true;
        i++;
        continue;
      }
      if (ch === "'" && !inDouble) {
        inSingle = !inSingle;
        out += ch;
        started = true;
        i++;
        continue;
      }
      if (ch === '"' && !inSingle) {
        inDouble = !inDouble;
        out += ch;
        started = true;
        i++;
        continue;
      }
      if ((ch === ' ' || ch === '\t') && !inSingle && !inDouble) {
        var j = i;
        while (j < line.length && (line.charAt(j) === ' ' || line.charAt(j) === '\t')) j++;
        if (!started) {
          // Leading indentation preserved verbatim.
          out += line.substring(i, j);
        } else if (j < line.length) {
          out += ' ';
        }
        i = j;
        continue;
      }
      out += ch;
      started = true;
      i++;
    }
    return out;
  }

  // Safe opt-in log compression over a block: stack frames, trace headers,
  // exception messages and caret lines are NEVER touched. Only whitespace on
  // plain log lines is normalized.
  function compressLogText(text) {
    if (typeof text !== 'string') return { text: '', linesCompressed: 0, charsSaved: 0 };
    var lines = text.split('\n');
    var out = [];
    var linesCompressed = 0;
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var cls = classifyLine(line);
      if (!cls.compressible || cls.isStackFrame || cls.isTraceHeader || cls.isExceptionLine || isCaretLine(line)) {
        out.push(line);
        continue;
      }
      var compressed = compressLogLine(line);
      if (compressed !== line) linesCompressed++;
      out.push(compressed);
    }
    var result = out.join('\n');
    return {
      text: result,
      linesCompressed: linesCompressed,
      charsSaved: text.length - result.length
    };
  }

  // Split text into lines keeping exact start/end offsets (end excludes newline).
  function splitLinesWithOffsets(text) {
    var out = [];
    var start = 0;
    var len = text.length;
    while (start < len) {
      var nl = text.indexOf('\n', start);
      if (nl === -1) {
        var raw = text.slice(start);
        if (raw.charAt(raw.length - 1) === '\r') raw = raw.slice(0, -1);
        out.push({ start: start, end: len, text: raw });
        return out;
      }
      var contentEnd = nl;
      if (contentEnd > start && text.charAt(contentEnd - 1) === '\r') contentEnd--;
      out.push({ start: start, end: contentEnd, text: text.slice(start, contentEnd) });
      start = nl + 1;
    }
    return out;
  }

  // Balanced JSON object/array extraction (validated by JSON.parse).
  function findJsonSpans(text, excludedRanges) {
    var spans = [];
    var n = text.length;
    var i = 0;
    function inExcluded(idx) {
      for (var k = 0; k < excludedRanges.length; k++) {
        if (idx >= excludedRanges[k].start && idx < excludedRanges[k].end) return true;
      }
      return false;
    }
    while (i < n) {
      var ch = text.charAt(i);
      if (ch !== '{' && ch !== '[') { i++; continue; }
      if (inExcluded(i)) { i++; continue; }
      var stack = [];
      var inStr = false;
      var esc = false;
      var j = i;
      var end = -1;
      while (j < n && j - i < 100000) {
        var c = text.charAt(j);
        if (inStr) {
          if (esc) esc = false;
          else if (c === '\\') esc = true;
          else if (c === '"') inStr = false;
        } else {
          if (c === '"') inStr = true;
          else if (c === '{' || c === '[') stack.push(c);
          else if (c === '}' || c === ']') {
            var open = stack.pop();
            if ((open === '{' && c !== '}') || (open === '[' && c !== ']')) { end = -1; break; }
            if (stack.length === 0) { end = j + 1; break; }
          }
        }
        j++;
      }
      if (end > i) {
        var sub = text.slice(i, end);
        var parsed = null;
        var ok = false;
        try { parsed = JSON.parse(sub); ok = true; } catch (eParse) { ok = false; }
        if (ok && parsed !== null && typeof parsed === 'object') {
          var nonEmpty = Array.isArray(parsed) ? parsed.length > 0 : Object.keys(parsed).length > 0;
          if (nonEmpty || sub.indexOf('\n') !== -1) {
            spans.push({ start: i, end: end, type: 'json', priority: 90, compressible: false });
            i = end;
            continue;
          }
        }
      }
      i++;
    }
    return spans;
  }

  function overlapsAny(cand, accepted) {
    for (var i = 0; i < accepted.length; i++) {
      if (cand.start < accepted[i].end && cand.end > accepted[i].start) return true;
    }
    return false;
  }

  function findProtectedSpans(text) {
    if (typeof text !== 'string' || !text) return [];
    var candidates = [];
    var m;

    // 1. Fenced code blocks (highest priority).
    var fenceRe = new RegExp(FENCED_RE.source, 'g');
    while ((m = fenceRe.exec(text)) !== null) {
      candidates.push({ start: m.index, end: m.index + m[0].length, type: 'code', priority: 100, compressible: false });
      if (m[0].length === 0) fenceRe.lastIndex++;
    }
    var fencedRanges = candidates.map(function (c) { return { start: c.start, end: c.end }; });

    // 2. JSON objects/arrays.
    var jsonSpans = findJsonSpans(text, fencedRanges);
    for (var j = 0; j < jsonSpans.length; j++) candidates.push(jsonSpans[j]);

    // 3. Line-based blocks: stack traces / logs, indented code, configs.
    var lines = splitLinesWithOffsets(text);
    var clsCache = lines.map(function (ln) { return classifyLine(ln.text); });

    var i = 0;
    while (i < lines.length) {
      var c = clsCache[i];
      var isBlockLine = c.isLog || c.isStackFrame || c.isTraceHeader || c.isExceptionLine;
      if (!isBlockLine) { i++; continue; }
      var startLine = i;
      var hasStack = c.isStackFrame || c.isTraceHeader || c.isExceptionLine;
      var lastNonBlank = i;
      var j2 = i + 1;
      var pyPrev = PYTHON_FILE_LINE_RE.test(lines[i].text);
      while (j2 < lines.length) {
        var lnText = lines[j2].text;
        var cc = clsCache[j2];
        var nextOk = cc.isLog || cc.isStackFrame || cc.isTraceHeader || cc.isExceptionLine;
        if (!nextOk && (isCaretLine(lnText) || (pyPrev && /^\s{2,}\S/.test(lnText)))) nextOk = true;
        if (!nextOk) break;
        if (cc.isStackFrame || cc.isTraceHeader || cc.isExceptionLine) hasStack = true;
        pyPrev = PYTHON_FILE_LINE_RE.test(lnText);
        lastNonBlank = j2;
        j2++;
      }
      candidates.push({
        start: lines[startLine].start,
        end: lines[lastNonBlank].end,
        type: hasStack ? 'stack-trace' : 'error-log',
        priority: 80,
        compressible: !hasStack
      });
      i = Math.max(j2, i + 1);
    }

    // Indented code lines (runs of lines indented by 4 spaces or a tab).
    i = 0;
    while (i < lines.length) {
      if (!clsCache[i].isIndentedCode) { i++; continue; }
      var sIdx = i;
      var eIdx = i;
      var k2 = i + 1;
      while (k2 < lines.length) {
        if (clsCache[k2].isIndentedCode) { eIdx = k2; k2++; continue; }
        if (lines[k2].text.trim() === '' && k2 + 1 < lines.length && clsCache[k2 + 1].isIndentedCode) {
          k2++;
          continue;
        }
        break;
      }
      candidates.push({
        start: lines[sIdx].start,
        end: lines[eIdx].end,
        type: 'code',
        priority: 60,
        compressible: false
      });
      i = Math.max(k2, eIdx + 1);
    }

    // Config blocks: >=2 consecutive config lines (single all-caps ENV assignment also protected).
    i = 0;
    while (i < lines.length) {
      if (!clsCache[i].isConfig) { i++; continue; }
      var cs = i;
      var ce = i;
      var k3 = i + 1;
      while (k3 < lines.length && clsCache[k3].isConfig && lines[k3].text.trim() !== '') {
        ce = k3;
        k3++;
      }
      var count = ce - cs + 1;
      var singleEnv = count === 1 && /^\s*[A-Z_][A-Z0-9_]*=[^\s#]+/.test(lines[cs].text);
      if (count >= 2 || singleEnv) {
        candidates.push({
          start: lines[cs].start,
          end: lines[ce].end,
          type: 'config',
          priority: 50,
          compressible: false
        });
      }
      i = Math.max(k3, i + 1);
    }

    // 4. Inline code, URLs, quoted strings.
    var icRe = new RegExp(INLINE_CODE_RE.source, 'g');
    while ((m = icRe.exec(text)) !== null) {
      candidates.push({ start: m.index, end: m.index + m[0].length, type: 'inline-code', priority: 40, compressible: false });
    }
    var uRe = new RegExp(URL_RE.source, 'g');
    while ((m = uRe.exec(text)) !== null) {
      candidates.push({ start: m.index, end: m.index + m[0].length, type: 'url', priority: 30, compressible: false });
    }
    var qRe = new RegExp(QUOTE_RE.source, 'g');
    while ((m = qRe.exec(text)) !== null) {
      candidates.push({ start: m.index, end: m.index + m[0].length, type: 'quote', priority: 20, compressible: false });
    }

    // Resolve overlaps: higher priority wins; longer span breaks ties; earlier wins last.
    candidates.sort(function (a, b) {
      if (b.priority !== a.priority) return b.priority - a.priority;
      var la = a.end - a.start;
      var lb = b.end - b.start;
      if (lb !== la) return lb - la;
      return a.start - b.start;
    });
    var accepted = [];
    for (var ci = 0; ci < candidates.length; ci++) {
      var cand = candidates[ci];
      if (cand.end <= cand.start) continue;
      if (!overlapsAny(cand, accepted)) {
        accepted.push(cand);
      }
    }
    accepted.sort(function (a, b) { return a.start - b.start; });

    // Strip trailing punctuation-only dot from standalone sentence-end URLs?
    // No: keep URL span consistent with ValidationEngine's URL regex, which also
    // includes the same characters; both use identical URL_RE semantics.
    return accepted.map(function (s) {
      return {
        start: s.start,
        end: s.end,
        type: s.type,
        value: text.slice(s.start, s.end),
        compressible: !!s.compressible,
        protected: true
      };
    });
  }

  function segment(text) {
    if (typeof text !== 'string' || !text) return [];
    var spans = findProtectedSpans(text);
    var out = [];
    var pos = 0;
    for (var i = 0; i < spans.length; i++) {
      var sp = spans[i];
      if (sp.start > pos) {
        out.push({ start: pos, end: sp.start, type: 'text', value: text.slice(pos, sp.start), protected: false, compressible: false });
      }
      out.push(sp);
      pos = sp.end;
    }
    if (pos < text.length) {
      out.push({ start: pos, end: text.length, type: 'text', value: text.slice(pos), protected: false, compressible: false });
    }
    return out;
  }

  // Whole-prompt classification for UI / analysis summaries.
  function classifyPrompt(text) {
    text = typeof text === 'string' ? text : '';
    var spans = findProtectedSpans(text);
    var counts = {
      code: 0, inlineCode: 0, json: 0, stackTrace: 0, errorLog: 0,
      config: 0, url: 0, quote: 0
    };
    for (var i = 0; i < spans.length; i++) {
      var t = spans[i].type;
      if (t === 'code') counts.code++;
      else if (t === 'inline-code') counts.inlineCode++;
      else if (t === 'json') counts.json++;
      else if (t === 'stack-trace') counts.stackTrace++;
      else if (t === 'error-log') counts.errorLog++;
      else if (t === 'config') counts.config++;
      else if (t === 'url') counts.url++;
      else if (t === 'quote') counts.quote++;
    }
    var hasProse = false;
    var segs = segment(text);
    for (var j = 0; j < segs.length; j++) {
      if (segs[j].type === 'text' && segs[j].value.replace(/\s+/g, '').length > 0) { hasProse = true; break; }
    }
    var techCount = 0;
    Object.keys(counts).forEach(function (k) { techCount += counts[k]; });

    var categories = [];
    if (counts.code) categories.push('code');
    if (counts.inlineCode) categories.push('inline-code');
    if (counts.stackTrace) categories.push('stack-trace');
    if (counts.errorLog) categories.push('error-log');
    if (counts.json) categories.push('json');
    if (counts.config) categories.push('config');
    if (counts.url) categories.push('url');
    if (counts.quote) categories.push('quote');
    if (hasProse) categories.push('prose');

    var primary = 'prose';
    if (techCount > 0) {
      if (hasProse) primary = 'mixed';
      else if (counts.code) primary = 'code';
      else if (counts.stackTrace) primary = 'stack-trace';
      else if (counts.errorLog) primary = 'error-log';
      else if (counts.json) primary = 'json';
      else if (counts.config) primary = 'config';
      else primary = 'mixed';
    }

    return {
      primary: primary,
      categories: categories,
      counts: counts,
      isTechnical: techCount > 0,
      hasProse: hasProse
    };
  }

  AI.ContentClassifier = {
    classifyPrompt: classifyPrompt,
    classifyLine: classifyLine,
    findProtectedSpans: findProtectedSpans,
    segment: segment,
    extractTimestamps: extractTimestamps,
    extractErrorCodes: extractErrorCodes,
    extractFilePaths: extractFilePaths,
    extractLineRefs: extractLineRefs,
    extractLogFields: extractLogFields,
    compressLogLine: compressLogLine,
    compressLogText: compressLogText,
    isStackFrame: isStackFrame
  };

})(typeof globalThis !== 'undefined' ? globalThis : window);
