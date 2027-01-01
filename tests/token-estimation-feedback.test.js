'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadExtension } = require('./helpers/loadExtension');

function loadAI() {
  return loadExtension().AI;
}

test('token estimation is always labeled as offline heuristic estimate with disclaimers', () => {
  const AI = loadAI();
  const TE = AI.TokenEstimator;

  const text = 'Please write a Python function that sorts a list of dictionaries by a given key and handles ties.';
  const n = TE.estimate(text, 'chatgpt');
  assert.equal(typeof n, 'number');
  assert.ok(Number.isFinite(n) && n > 0);
  assert.equal(TE.estimate('', 'chatgpt'), 0);
  assert.equal(TE.estimate(null), 0);

  const det = TE.estimateDetailed(text, 'chatgpt');
  assert.equal(det.tokens, n);
  assert.equal(det.label, 'Offline estimate');
  assert.equal(det.isOfflineEstimate, true);
  assert.equal(det.method, 'offline-heuristic');
  assert.equal(det.platform, 'chatgpt');
  assert.match(det.disclaimer, /Offline estimate/);
  assert.match(det.disclaimer, /not an official model tokenizer count/);

  const pair = TE.estimatePair(text, 'Write a Python key-sort function with tie handling.', 'chatgpt');
  assert.equal(pair.label, 'Offline estimate');
  assert.equal(pair.isOfflineEstimate, true);
  assert.equal(pair.method, 'offline-heuristic');
  assert.equal(pair.platform, 'chatgpt');
  assert.match(pair.disclaimer, /not an official model tokenizer count/);
});

test('provider-specific offline profiles apply distinct heuristics where supported and share base where not', () => {
  const AI = loadAI();
  const TE = AI.TokenEstimator;

  const codeAndLinks = 'Check ```python\nx = "hello"\n``` at https://example.com/a and https://example.com/b plus "quoted words".';
  const est = (p) => TE.estimate(codeAndLinks, p);

  assert.equal(est('deepseek'), est('generic'), 'deepseek adapter uses base local estimator');
  assert.equal(est('unknown-provider'), est('generic'), 'unknown platform falls back to base local estimator');
  assert.ok(est('chatgpt') > est('deepseek'), 'chatgpt code-fence weighting > base on fenced code');
  assert.ok(est('claude') > est('chatgpt'), 'claude fence+quote weighting > fence-only weighting when quotes present');
  assert.ok(est('gemini') > est('deepseek'), 'gemini URL weighting > base when URLs present');
  assert.equal(est('aistudio'), est('gemini'), 'aistudio shares gemini-family heuristic');
  assert.equal(est('copilot'), est('chatgpt'), 'copilot shares OpenAI-family fence heuristic');
  assert.ok(est('perplexity') > est('deepseek'), 'perplexity citation URL weighting kicks in for 2 URLs');
  assert.ok(est('perplexity') < est('gemini'), 'perplexity URL weighting is half-weight vs gemini full weight');

  // estimatePair uses the platform profile for both sides and exact arithmetic.
  const pairClaude = TE.estimatePair('```js\nconst a = "one";\n```\nhttps://example.com', '```js\nconst a = "one";\n```', 'claude');
  assert.equal(pairClaude.originalTokens, est('claude') && TE.estimate('```js\nconst a = "one";\n```\nhttps://example.com', 'claude'));
  assert.equal(pairClaude.optimizedTokens, TE.estimate('```js\nconst a = "one";\n```', 'claude'));
  assert.equal(pairClaude.provider, 'claude');
});

test('estimatePair arithmetic is exact and reports zero or negative savings truthfully', () => {
  const AI = loadAI();
  const TE = AI.TokenEstimator;

  const empty = TE.estimatePair('', '', 'chatgpt');
  assert.equal(empty.originalTokens, 0);
  assert.equal(empty.optimizedTokens, 0);
  assert.equal(empty.savedTokens, 0);
  assert.equal(empty.savedPercent, 0);

  const orig = 'Please just write a very long detailed explanation of how database indexing works in PostgreSQL for beginners.';
  const shorter = 'Explain PostgreSQL indexing.';
  const p1 = TE.estimatePair(orig, shorter, 'claude');
  assert.equal(p1.savedTokens, p1.originalTokens - p1.optimizedTokens);
  assert.equal(p1.savedPercent, p1.originalTokens > 0 ? Math.round((p1.savedTokens / p1.originalTokens) * 1000) / 10 : 0);

  const same = TE.estimatePair(orig, orig, 'claude');
  assert.equal(same.savedTokens, 0);
  assert.equal(same.savedPercent, 0);

  const longer = shorter + ' Include covering indexes, partial indexes, bloom filters, GIN indexes, BRIN indexes, and vacuum internals in depth.';
  const neg = TE.estimatePair(shorter, longer, 'chatgpt');
  assert.ok(neg.savedTokens < 0, 'negative savings reported as negative, never clamped to 0');
  assert.ok(neg.savedPercent < 0, 'negative reduction percent reported truthfully');
  assert.equal(neg.savedTokens, neg.originalTokens - neg.optimizedTokens);

  // Optimizer stats facade preserves exact pair numbers and offline label.
  const stats = AI.PromptOptimizer.buildStats(shorter, longer, { platform: 'chatgpt' });
  assert.equal(stats.savedTokens, neg.savedTokens);
  assert.equal(stats.savedPercent, neg.savedPercent);
  assert.equal(stats.label, 'Offline estimate');
  assert.equal(stats.isOfflineEstimate, true);
  assert.match(stats.disclaimer, /Offline estimate/);

  // buildExplanation never dresses up negative savings as a reduction.
  const expl = AI.PromptOptimizer.buildExplanation(shorter, { text: longer, changed: true, reason: 'ok', stats }, { platform: 'chatgpt' });
  assert.ok(expl.reasons.some((r) => r.includes('not shorter in estimated tokens')));
});
