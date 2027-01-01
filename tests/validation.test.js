'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadExtension } = require('./helpers/loadExtension');

test('validation accepts unchanged text and pure filler/whitespace removal', () => {
  const AI = loadExtension().AI;
  const orig = 'Please just write a Python script to parse 50 CSV files.';
  assert.equal(AI.ValidationEngine.validate(orig, orig).valid, true);
  const v = AI.ValidationEngine.validate(orig, 'write Python script to parse 50 CSV files.');
  assert.equal(v.valid, true, JSON.stringify(v.issues));
});

test('validation rejects missing meaningful content words', () => {
  const AI = loadExtension().AI;
  const v = AI.ValidationEngine.validate('Write code with ```js\nconsole.log(1)\n``` and visit https://example.com for 42 items', 'Write code and visit https://example.com');
  assert.equal(v.valid, false);
  assert.ok(v.issues.length > 0);
});

test('validation rejects altered code blocks, inline code, URLs, numbers, and quotes', () => {
  const AI = loadExtension().AI;
  const base = 'Explain ```py\nprint(1)\n``` with `foo()` and "exact quote" from https://example.com/a at 99.';
  const cases = [
    base.replace('print(1)', 'print(2)'),
    base.replace('`foo()`', '`bar()`'),
    base.replace('"exact quote"', '"changed"'),
    base.replace('https://example.com/a', 'https://example.com/b'),
    base.replace('99', '100'),
    'Explain code'
  ];
  for (const bad of cases) {
    const v = AI.ValidationEngine.validate(base, bad);
    assert.equal(v.valid, false, 'expected invalid for: ' + bad);
    assert.ok(Array.isArray(v.issues) && v.issues.length > 0);
  }
});

test('validation allows deduplicating repeated numbers/URLs but rejects dropping distinct ones', () => {
  const AI = loadExtension().AI;
  const orig = 'Run step 7 on https://example.com. Run step 7 on https://example.com.';
  const dedup = 'Run step 7 on https://example.com.';
  assert.equal(AI.ValidationEngine.validate(orig, dedup).valid, true);
  assert.equal(AI.ValidationEngine.validate(orig, 'Run step on https://example.com.').valid, false);
});

test('validation rejects any change to Nepali/Devanagari characters', () => {
  const AI = loadExtension().AI;
  const orig = 'मलाई यो कोड बुझाइदिनुहोस्';
  assert.equal(AI.ValidationEngine.validate(orig, orig).valid, true);
  assert.equal(AI.ValidationEngine.validate(orig, 'मलाई कोड').valid, false);
});

test('validation handles non-string inputs safely', () => {
  const AI = loadExtension().AI;
  assert.equal(AI.ValidationEngine.validate(null, 'x').valid, false);
  assert.equal(AI.ValidationEngine.validate('x', undefined).valid, false);
});
