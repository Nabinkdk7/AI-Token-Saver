'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadExtension } = require('./helpers/loadExtension');

function loadAI() {
  return loadExtension().AI;
}

test('ContentClassifier identifies code, inline code, JSON, config, stack trace, URL, quote and log segments', () => {
  const AI = loadAI();
  const C = AI.ContentClassifier;

  const proseError = 'Please just explain what an ERROR status and an INFO message mean in this API response.';
  const proseSegs = C.segment(proseError);
  assert.equal(proseSegs.length, 1);
  assert.equal(proseSegs[0].type, 'text');
  assert.equal(proseSegs[0].protected, false);
  assert.equal(C.classifyLine(proseError).isLog, false, 'mid-sentence ERROR/INFO words are not log lines');

  const fenced = '```python\ndef just_add(a, b):\n    # just a comment, actually keep  spaces\n    return a  +  b\n```';
  const inline = '`const  x  =  "just  text"`';
  const url = 'https://example.com/docs/just-start?mode=raw';
  const quote = '"Do not just change these  two spaces"';
  const jsonBlock = '{\n  "msg": "just  a  message",\n  "important": true,\n  "retries": 3\n}';
  const yamlConfig = 'host: localhost\nport: 5432\nreplicas: 3';
  const envConfig = 'DATABASE_URL=postgres://localhost:5432/app\nAPI_TIMEOUT=30';
  const indented = '    def  add(a, b):\n        return a  +  b  # just note';
  const stack = "TypeError: Cannot read properties of undefined (reading 'id')\n    at getUser (/srv/app/src/user.js:42:15)\n    at processTicksAndRejections (node:internal/process/task_queues:96:5)";

  const prompt = [
    'Please just review these technical snippets carefully and do not modify any of them.',
    fenced,
    'Inline snippet: ' + inline + ' from ' + url,
    'Exact wording required: ' + quote,
    jsonBlock,
    yamlConfig,
    envConfig,
    indented,
    stack,
    'Summarize the risks without changing any identifiers.'
  ].join('\n\n');

  const types = C.segment(prompt).map((s) => s.type);
  for (const expected of ['code', 'inline-code', 'url', 'quote', 'json', 'config', 'stack-trace', 'text']) {
    assert.ok(types.includes(expected), 'expected segment type ' + expected + ' in ' + JSON.stringify(types));
  }

  // Stack traces must NEVER be compressed even when compressLogs=true.
  for (const compressLogs of [false, true]) {
    const r = AI.PromptOptimizer.optimizeWithValidation(prompt, { platform: 'chatgpt', compressLogs });
    assert.equal(r.changed, true, 'prose around snippets still optimizes');
    assert.equal(r.reason, 'ok');
    for (const snippet of [fenced, inline, url, quote, jsonBlock, yamlConfig, envConfig, indented, stack]) {
      assert.ok(r.text.includes(snippet), 'snippet kept verbatim (compressLogs=' + compressLogs + '): ' + snippet.slice(0, 50));
    }
    assert.ok(!r.text.includes('Please just review'), 'filler/opener removed from prose lead-in');
    assert.ok(r.text.includes('review these technical snippets carefully'), 'prose instruction body kept');
    assert.equal(r.validation.valid, true);
  }
});

test('ContentClassifier protected spans survive directly through PromptOptimizer.optimize and classifyPrompt counts them', () => {
  const AI = loadAI();
  const snippet = 'Use `x  =  just_value` and check https://example.com/a-b?c=1.';
  const segs = AI.PromptOptimizer.splitIntoSegments(snippet);
  const protectedSegs = segs.filter((s) => s.protected);
  assert.ok(protectedSegs.length >= 2, 'inline code and URL marked protected');

  const origRaw = AI.PromptOptimizer.optimize(snippet);
  assert.ok(origRaw.text.includes('`x  =  just_value`'));
  assert.ok(origRaw.text.includes('https://example.com/a-b?c=1'));

  const summary = AI.ContentClassifier.classifyPrompt('```js\nlet a = 1;\n```\nUse `inline` and {"k": 1}');
  assert.equal(typeof summary, 'object');
});

test('long error logs: verbatim by default, opt-in compression preserves timestamps, codes, paths, line numbers, stack frames and quotes', () => {
  const AI = loadAI();
  const C = AI.ContentClassifier;

  const logLines = [];
  for (let i = 0; i < 60; i++) {
    const sec = String(i % 60).padStart(2, '0');
    logLines.push(`2026-03-01T08:15:${sec}Z  ERROR  ERR_DB_TIMEOUT  query failed at /srv/app/db/pool.js:214:19  line 42  user="alice  bob"`);
  }
  const logBlock = logLines.join('\n');
  const prompt = 'Please just analyze these error logs and find the root cause without guessing.\n' +
    logBlock +
    '\n\nTypeError: cannot read property x\n    at getUser (/srv/app/db/pool.js:214:19)\n    at main (/srv/app/index.js:10:3)' +
    '\n\nActually, summarize the main error code and return JSON.';

  // 1. Default (compressLogs omitted) and explicit false: log lines 100% verbatim.
  for (const opts of [{}, { compressLogs: false }]) {
    const r = AI.PromptOptimizer.optimizeWithValidation(prompt, opts);
    assert.equal(r.changed, true, 'prose around logs can still be optimized');
    assert.ok(r.text.includes(logBlock), 'all 60 log lines verbatim by default');
    assert.ok(r.text.includes('    at getUser (/srv/app/db/pool.js:214:19)'), 'stack frame verbatim');
    const expl = AI.PromptOptimizer.buildExplanation(prompt, r, opts);
    assert.ok(!expl.rulesApplied.includes('compress-logs-optin'), 'opt-in log rule never reported when disabled');
    assert.ok(!expl.removed.some((x) => x.type === 'log-whitespace'));
  }

  // 2. Explicit opt-in compressLogs=true: non-quoted runs on plain log lines collapse;
  //    every timestamp, error code, path, line ref, stack frame and quoted string survives.
  const on = AI.PromptOptimizer.optimizeWithValidation(prompt, { compressLogs: true, platform: 'chatgpt' });
  assert.equal(on.changed, true);
  assert.equal(on.reason, 'ok');
  assert.equal(on.validation.valid, true, 'validation passes for safe opt-in log compression: ' + JSON.stringify(on.validation.issues));
  assert.ok(!on.text.includes('  ERROR  '), 'double spaces outside quotes collapsed on log lines');
  assert.ok(on.text.includes('"alice  bob"'), 'quoted internal double spaces untouched');

  const origFields = C.extractLogFields(prompt);
  const optFields = C.extractLogFields(on.text);
  for (const key of ['timestamps', 'errorCodes', 'filePaths', 'lineNumbers', 'stackFrames']) {
    assert.deepEqual(Array.from(optFields[key]).sort(), Array.from(origFields[key]).sort(), 'log field preserved: ' + key);
  }
  assert.ok(origFields.timestamps.length >= 60, 'test fixture has real timestamps');
  assert.ok(origFields.errorCodes.includes('ERR_DB_TIMEOUT'), 'test fixture has real error codes');
  assert.ok(origFields.filePaths.length > 0, 'test fixture has real file paths');
  assert.ok(origFields.lineNumbers.length > 0, 'test fixture has real line references');

  const explOn = AI.PromptOptimizer.buildExplanation(prompt, on, { compressLogs: true });
  assert.ok(explOn.rulesApplied.includes('compress-logs-optin'), 'opt-in rule transparently reported');
  assert.ok(!explOn.rulesApplied.includes('collapse-spaces'), 'prose space collapse not falsely claimed for pure log whitespace');
  assert.equal(explOn.compressLogs, true);

  // 3. Validator catches tampered log fields and non-opt-in log rewrites.
  const tamperedCode = on.text.replace('ERR_DB_TIMEOUT', 'ERR_OTHER_FAILURE');
  const vCode = AI.ValidationEngine.validate(prompt, tamperedCode, { compressLogs: true });
  assert.equal(vCode.valid, false, 'altered error code rejected even in compressLogs mode');

  const firstLineCollapsed = logLines[0].replace(/ {2}/g, ' ');
  const vDefault = AI.ValidationEngine.validate('Logs:\n' + logLines[0], 'Logs:\n' + firstLineCollapsed, { compressLogs: false });
  assert.equal(vDefault.valid, false, 'log line spacing change rejected when compressLogs is false');

  // 4. BehaviorTester local checks pass on opt-in compressed output and fail if log fields dropped.
  const btOn = AI.BehaviorTester.runLocalChecks(prompt, on.text, { compressLogs: true });
  assert.equal(btOn.passed, true, 'local checks pass on opt-in compressed logs');
  const brokenLogs = on.text.replace('2026-03-01T08:15:00Z', '2026-03-01T09:99:99Z');
  const btBroken = AI.BehaviorTester.runLocalChecks(prompt, brokenLogs, { compressLogs: true });
  assert.equal(btBroken.passed, false, 'changing a log timestamp fails local behavior checks');
});
