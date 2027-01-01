'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadExtension } = require('./helpers/loadExtension');

function loadAI() {
  return loadExtension().AI;
}

test('semantic safety: negations, modals, "only", "at least", numeric limits and JSON format survive optimization', () => {
  const AI = loadAI();

  const r1 = AI.PromptOptimizer.optimizeWithValidation(
    'Please just write a function that must not mutate the input array and returns JSON.',
    { platform: 'chatgpt' }
  );
  assert.equal(r1.changed, true);
  assert.equal(r1.reason, 'ok');
  assert.equal(r1.validation.valid, true);
  assert.match(r1.text, /\bmust not\b/i);
  assert.match(r1.text, /\bJSON\b/);

  const r2 = AI.PromptOptimizer.optimizeWithValidation(
    'Summarize this in at most 100 words without using bullet points. Actually, just keep it concise.',
    { platform: 'claude' }
  );
  assert.equal(r2.changed, true);
  assert.match(r2.text, /at most 100 words/i);
  assert.match(r2.text, /\bwithout\b/i);
  assert.match(r2.text, /bullet points/i);

  const r3 = AI.PromptOptimizer.optimizeWithValidation(
    'Please just make sure you can only use the standard library and cannot access the network. At least 3 examples are required.',
    { platform: 'gemini' }
  );
  assert.equal(r3.changed, true);
  assert.match(r3.text, /\bonly\b/i);
  assert.match(r3.text, /\bcannot\b/i);
  assert.match(r3.text, /at least 3 examples/i);

  const r4 = AI.PromptOptimizer.optimizeWithValidation(
    'Never delete records before 2024 without a backup; avoid dropping columns.',
    { platform: 'chatgpt' }
  );
  assert.match(r4.text, /\bNever\b/i);
  assert.match(r4.text, /\bbefore 2024\b/i);
  assert.match(r4.text, /\bwithout\b/i);
  assert.match(r4.text, /\bavoid\b/i);
});

test('semantic safety: "important", uncertainty ("maybe"/"perhaps") and "well" are never stripped by filler rules', () => {
  const AI = loadAI();

  const imp = AI.PromptOptimizer.optimizeWithValidation(
    'It is very important that you do not delete 42 records from the production database.',
    { platform: 'chatgpt' }
  );
  assert.match(imp.text, /\bimportant\b/i, '"important" must survive');
  assert.match(imp.text, /\bnot\b/i, 'negation must survive');
  assert.match(imp.text, /\b42\b/, 'number must survive');

  const impOpener = AI.PromptOptimizer.optimizeWithValidation(
    'It is important to note that you must keep credentials secret.',
    { platform: 'chatgpt' }
  );
  assert.match(impOpener.text, /\bimportant\b/i, 'opener stripping must never remove "important"');
  assert.match(impOpener.text, /\bmust\b/i);

  const unc = AI.PromptOptimizer.optimizeWithValidation(
    'Please just draft a plan. Maybe we should use PostgreSQL or perhaps MySQL. It works well as well as Redis.',
    { platform: 'chatgpt' }
  );
  assert.equal(unc.changed, true);
  assert.match(unc.text, /\bMaybe\b/);
  assert.match(unc.text, /\bperhaps\b/i);
  assert.match(unc.text, /works well/);
  assert.match(unc.text, /as well as/);

  // Validation engine itself also refuses to drop "important" or negations/modals.
  const vImp = AI.ValidationEngine.validate('This is important for security.', 'This is for security.');
  assert.equal(vImp.valid, false);
  assert.equal(vImp.checks.meaning, false);

  const vCan = AI.ValidationEngine.validate('You can retry once but must not loop.', 'You retry once but loop.');
  assert.equal(vCan.valid, false);
  assert.equal(vCan.checks.constraints, false);
});

test('semantic safety: duplicate instructions and filler openers collapse while keeping one full instruction', () => {
  const AI = loadAI();

  const dup = AI.PromptOptimizer.optimizeWithValidation(
    'Please write a function to sort items. Do not use external libraries. Do not use external libraries.',
    { platform: 'chatgpt' }
  );
  assert.equal(dup.changed, true);
  const copies = (dup.text.match(/Do not use external libraries\./g) || []).length;
  assert.equal(copies, 1, 'one full copy of repeated constraint remains');

  const politeDup = AI.PromptOptimizer.optimizeWithValidation(
    'In my opinion, please just run the parser tests. Run the parser tests.',
    { platform: 'chatgpt' }
  );
  assert.equal(politeDup.changed, true);
  assert.ok(!/in my opinion/i.test(politeDup.text));
  assert.match(politeDup.text, /run the parser tests/i);

  const title = AI.PromptOptimizer.optimizeWithValidation(
    'Dr. Sharma said the parser fails on empty input. Actually, just summarize the bug report for Dr. Patel.',
    { platform: 'chatgpt' }
  );
  assert.ok(title.text.includes('Dr. Sharma'), 'title abbreviation not split or mangled');
  assert.ok(title.text.includes('Dr. Patel'), 'second title abbreviation intact');
});

test('semantic safety: ValidationEngine rejects dropped constraints, formats, numbers and content words directly', () => {
  const AI = loadAI();
  const V = AI.ValidationEngine;

  const cases = [
    ['constraint not', 'You must not share private keys.', 'You must share private keys.'],
    ['constraint only', 'Use only the standard library.', 'Use the library.'],
    ['constraint at least', 'Provide at least 5 examples.', 'Provide examples.'],
    ['format JSON', 'Return the answer as JSON with 2 keys.', 'Return the answer as plain text.'],
    ['format table limit', 'Format the output as a table with 3 columns.', 'Format the output as prose.'],
    ['numeric limit', 'Write at most 100 words about caching.', 'Write words about caching.'],
    ['content words', 'Explain database replication lag under heavy write load.', 'Explain it.']
  ];
  for (const [label, orig, opt] of cases) {
    const v = V.validate(orig, opt, {});
    assert.equal(v.valid, false, label + ' should be rejected');
    assert.ok(v.issues.length > 0, label + ' has explanatory issues');
    assert.equal(typeof v.disclaimer, 'string');
    assert.match(v.disclaimer, /not a guarantee/i);
  }
});

test('safe fallback: monkeypatched validation failure returns exact original and honest explanation', () => {
  const AI = loadAI();
  const origValidate = AI.ValidationEngine.validate;
  const input = 'Please just write a Python function to compute Fibonacci numbers iteratively.';
  try {
    AI.ValidationEngine.validate = function () {
      return { valid: false, issues: ['forced test failure'], checks: { constraints: false } };
    };
    const res = AI.PromptOptimizer.optimizeWithValidation(input, { platform: 'chatgpt' });
    assert.equal(res.changed, false);
    assert.equal(res.text, input, 'exact original string returned');
    assert.equal(res.reason, 'validation-failed');
    assert.deepEqual(Array.from(res.validation.issues), ['forced test failure']);

    const expl = AI.PromptOptimizer.buildExplanation(input, res, { platform: 'chatgpt' });
    assert.equal(expl.changed, false);
    assert.equal(expl.safetyStatus, 'rejected');
    assert.match(expl.safetyLabel, /original kept/i);
    const html = AI.PromptOptimizer.formatExplanationHtml(expl);
    assert.ok(html.includes('Candidate rejected by safety validation'));
    assert.ok(html.includes('forced test failure'));
  } finally {
    AI.ValidationEngine.validate = origValidate;
  }
});

test('safe fallback: zero or negative estimated token savings keep original unless explicitly allowed', () => {
  const AI = loadAI();
  const origPair = AI.TokenEstimator.estimatePair;
  const input = 'Please just write a function that validates email addresses and returns JSON.';

  try {
    for (const saved of [0, -4]) {
      AI.TokenEstimator.estimatePair = function (o, p, platform) {
        return {
          originalTokens: 50,
          optimizedTokens: 50 - saved,
          savedTokens: saved,
          savedPercent: saved === 0 ? 0 : -8,
          platform: platform || 'generic',
          label: 'Offline estimate',
          isOfflineEstimate: true
        };
      };
      const res = AI.PromptOptimizer.optimizeWithValidation(input, { platform: 'chatgpt' });
      assert.equal(res.changed, false, 'saved=' + saved + ' must fall back');
      assert.equal(res.text, input);
      assert.equal(res.reason, 'no-token-savings');
      assert.equal(res.stats.savedTokens, saved, 'stats still report the truthful estimate');

      const expl = AI.PromptOptimizer.buildExplanation(input, res, { platform: 'chatgpt' });
      assert.equal(expl.safetyStatus, 'not-applied');
      assert.ok(expl.tokens && expl.tokens.savedTokens === saved, 'explanation shows real non-positive saving');
    }

    // Explicit opt-in override permits a validated change with zero savings.
    AI.TokenEstimator.estimatePair = function () {
      return { originalTokens: 50, optimizedTokens: 50, savedTokens: 0, savedPercent: 0, platform: 'chatgpt', label: 'Offline estimate', isOfflineEstimate: true };
    };
    const allowed = AI.PromptOptimizer.optimizeWithValidation(input, { platform: 'chatgpt', allowZeroOrNegative: true });
    assert.equal(allowed.changed, true);
    assert.equal(allowed.reason, 'ok');
  } finally {
    AI.TokenEstimator.estimatePair = origPair;
  }
});

test('safe fallback: no-change prompts and pure filler never return an empty string or claim savings', () => {
  const AI = loadAI();
  const clean = 'The database replication pipeline processes Kafka events into PostgreSQL tables nightly.';
  const r = AI.PromptOptimizer.optimizeWithValidation(clean, { platform: 'deepseek' });
  assert.equal(r.changed, false);
  assert.equal(r.reason, 'no-change');
  assert.equal(r.text, clean);
  assert.equal(r.stats, null);

  const pureFiller = 'Um, hmm, okay, thanks!';
  const pf = AI.PromptOptimizer.optimizeWithValidation(pureFiller, {});
  assert.equal(pf.changed, false);
  assert.equal(pf.text, pureFiller, 'pure-filler input returns original rather than empty string');

  for (const bad of ['', '   \n\t  ', null, undefined, 123]) {
    const res = AI.PromptOptimizer.optimizeWithValidation(bad, {});
    assert.equal(res.changed, false);
    assert.equal(typeof res.text, 'string');
  }

  const expl = AI.PromptOptimizer.buildExplanation(clean, r, {});
  assert.match(expl.disclaimer, /cannot prove identical model responses/);
  assert.ok(expl.safetyLabel.length > 0);
});
