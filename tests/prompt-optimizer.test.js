'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadExtension } = require('./helpers/loadExtension');

function load() {
  const ctx = loadExtension();
  return ctx.AI;
}

test('optimizer removes filler words and deduplicates whitespace', () => {
  const AI = load();
  const input = 'Please  just   write a function that adds two numbers and returns the result.';
  const res = AI.PromptOptimizer.optimizeWithValidation(input);
  assert.equal(res.changed, true, 'expected optimization to be applied');
  assert.ok(!/\bjust\b/i.test(res.text), 'filler word "just" should be removed');
  assert.ok(!/ {2,}/.test(res.text), 'duplicated spaces removed');
  assert.ok(res.text.includes('function'));
});

test('optimizer removes filler phrases and redundant sentence openers', () => {
  const AI = load();
  const input = 'In my opinion, I think that you should write tests for the parser module.';
  const res = AI.PromptOptimizer.optimizeWithValidation(input);
  assert.equal(res.changed, true);
  assert.ok(!/in my opinion/i.test(res.text));
  assert.ok(!/i think/i.test(res.text));
  assert.ok(res.text.includes('parser module'));

  const noteInput = 'Note that PostgreSQL uses MVCC for concurrency control.';
  const noteRes = AI.PromptOptimizer.optimizeWithValidation(noteInput);
  assert.equal(noteRes.changed, true);
  assert.ok(noteRes.text.includes('PostgreSQL uses MVCC'));
});

test('optimizer removes repeated instructions (duplicates), including ones with numbers', () => {
  const AI = load();
  const input = 'Write a function to compute the sum of numbers. Write a function to compute the sum of numbers.';
  const analysis = AI.PromptAnalyzer.analyze(input);
  assert.ok(analysis.duplicateInstructions.length >= 1, 'duplicate instructions detected');
  const res = AI.PromptOptimizer.optimizeWithValidation(input);
  assert.equal(res.changed, true);
  const occurrences = res.text.split('Write a function to compute the sum of numbers').length - 1;
  assert.equal(occurrences, 1);

  const numDup = 'Note that PostgreSQL 16 supports JSONB indexes. Note that PostgreSQL 16 supports JSONB indexes.';
  const numRes = AI.PromptOptimizer.optimizeWithValidation(numDup);
  assert.equal(numRes.changed, true);
  assert.ok(numRes.text.includes('16'), 'number survives deduplication');
  assert.ok(numRes.text.includes('PostgreSQL'));
  assert.ok(numRes.text.includes('JSONB'));

  const punctDup = 'Explain recursion clearly! Explain recursion clearly?';
  const punctRes = AI.PromptOptimizer.optimizeWithValidation(punctDup);
  assert.equal(punctRes.changed, true);
  assert.equal(punctRes.text.indexOf('recursion'), punctRes.text.lastIndexOf('recursion'));
});

test('optimizer preserves fenced code blocks verbatim even when they contain filler words', () => {
  const AI = load();
  const code = '```js\nfunction  add(a,b){ return a+b; } // just do it\nconst s = "really very just";\n```';
  const input = 'Actually, please explain this code and note that it is very important:\n' + code;
  const res = AI.PromptOptimizer.optimizeWithValidation(input);
  assert.ok(res.text.includes(code), 'code block preserved exactly');
  assert.ok(res.text.includes('very important') === false, 'filler outside code can be cleaned');
});

test('optimizer never modifies inline code, quoted strings, or URLs containing filler words', () => {
  const AI = load();
  const inline = '`just`';
  const quote = '"really very just do it"';
  const url = 'https://example.com/just-really/page?id=42';
  const input = 'Please just check ' + inline + ' and read ' + quote + ' at ' + url + ' for 42 items.';
  const res = AI.PromptOptimizer.optimizeWithValidation(input);
  assert.ok(res.text.includes(inline), 'inline code untouched');
  assert.ok(res.text.includes(quote), 'quoted string untouched');
  assert.ok(res.text.includes(url), 'URL untouched');
  assert.ok(res.text.includes('42'));
  assert.ok(!/\bjust check\b/i.test(res.text), 'standalone filler outside protected spans removed');
});

test('optimizer preserves technical terms, proper names, and output format instructions', () => {
  const AI = load();
  const input = 'Please basically ask Dr. Sharma to format the Kubernetes audit results as a JSON array with keys "pod" and "status" for 42 pods in PostgreSQL.';
  const res = AI.PromptOptimizer.optimizeWithValidation(input);
  assert.equal(res.changed, true);
  for (const term of ['Dr.', 'Sharma', 'Kubernetes', 'JSON', '"pod"', '"status"', '42', 'PostgreSQL']) {
    assert.ok(res.text.includes(term), term + ' must be preserved');
  }
});

test('optimizer returns original when validation engine flags an unsafe change', () => {
  const ctx = loadExtension();
  const AI = ctx.AI;
  const original = 'Please just write a Python function to parse XML into JSON objects.';
  AI.ValidationEngine.validate = function () {
    return { valid: false, issues: ['forced validation failure for test'] };
  };
  const res = AI.PromptOptimizer.optimizeWithValidation(original);
  assert.equal(res.changed, false);
  assert.equal(res.reason, 'validation-failed');
  assert.equal(res.text, original, 'exact original returned on validation failure');
});

test('optimizer returns original rather than an empty string when input is pure filler', () => {
  const AI = load();
  const input = 'just basically actually';
  const res = AI.PromptOptimizer.optimizeWithValidation(input);
  assert.equal(res.text, input);
  assert.equal(res.changed, false);
});

test('English technical prompts keep meaning and language', () => {
  const AI = load();
  const input = 'I think that you should basically write a Python function named parseCsv that handles 100 rows and returns JSON.';
  const res = AI.PromptOptimizer.optimizeWithValidation(input);
  assert.equal(res.changed, true);
  const analysis = AI.PromptAnalyzer.analyze(res.text);
  assert.equal(analysis.language, 'en');
  for (const token of ['Python', 'function', 'parseCsv', '100', 'JSON']) {
    assert.ok(res.text.includes(token), token + ' must be preserved');
  }
});

test('Nepali prompts are preserved in Nepali', () => {
  const AI = load();
  const input = 'कृपया मलाई जावास्क्रिप्टमा एक फंक्शन बनाइदिनुहोस् जसले १० वटा संख्याको योग निकाल्छ।';
  const analysis = AI.PromptAnalyzer.analyze(input);
  assert.equal(analysis.hasNepali, true);
  assert.equal(analysis.language, 'ne');
  const res = AI.PromptOptimizer.optimizeWithValidation(input);
  assert.equal(res.text, input);
  assert.equal(AI.PromptAnalyzer.analyze(res.text).language, 'ne');
});

test('mixed Nepali-English prompts keep both languages and technical tokens', () => {
  const AI = load();
  const input = 'मलाई एक Python function बनाइदिनुहोस् जसले CSV फाइल पढ्छ र 42 वटा items समात्छ।';
  const analysis = AI.PromptAnalyzer.analyze(input);
  assert.equal(analysis.language, 'mixed');
  assert.equal(analysis.hasNepali, true);
  assert.equal(analysis.hasEnglish, true);
  const res = AI.PromptOptimizer.optimizeWithValidation(input);
  assert.ok(res.text.includes('Python'));
  assert.ok(res.text.includes('function'));
  assert.ok(res.text.includes('CSV'));
  assert.ok(res.text.includes('42'));
  const outAnalysis = AI.PromptAnalyzer.analyze(res.text);
  assert.equal(outAnalysis.hasNepali, true);
  assert.equal(outAnalysis.hasEnglish, true);
  assert.equal(outAnalysis.language, 'mixed');
});

test('optimizer returns original text when no safe optimization is needed', () => {
  const AI = load();
  const technical = 'Implement quicksort with pivot selection in Python; average complexity O(n log n), worst O(n^2).';
  const res = AI.PromptOptimizer.optimizeWithValidation(technical);
  assert.equal(res.text, technical);
  assert.equal(res.changed, false);
});

test('empty, whitespace-only, and non-string prompts are handled safely', () => {
  const AI = load();
  assert.equal(AI.PromptOptimizer.optimizeWithValidation('').text, '');
  assert.equal(AI.PromptOptimizer.optimizeWithValidation('   ').text, '   ');
  assert.equal(AI.PromptOptimizer.optimizeWithValidation(null).text, '');
  assert.equal(AI.PromptOptimizer.optimizeWithValidation(undefined).text, '');
  assert.equal(AI.PromptOptimizer.optimize(null).changed, false);
});
