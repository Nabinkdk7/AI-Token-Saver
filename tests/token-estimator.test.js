'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadExtension } = require('./helpers/loadExtension');

test('offline tokenizer estimates tokens for non-empty text and 0 for empty', () => {
  const AI = loadExtension().AI;
  assert.equal(AI.Tokenizer.estimate(''), 0);
  assert.equal(AI.Tokenizer.estimate('   \n  '), 0);
  const n = AI.Tokenizer.estimate('Write a function that returns the sum of two numbers');
  assert.ok(n > 0);
  assert.ok(typeof n === 'number' && Number.isFinite(n));
});

test('bundled vocabulary words count as single tokens; long unknown words split', () => {
  const AI = loadExtension().AI;
  assert.equal(AI.Tokenizer.isVocabularyWord('function'), true);
  assert.equal(AI.Tokenizer.isVocabularyWord('the'), true);
  assert.equal(AI.Tokenizer.isVocabularyWord('supercalifragilistic'), false);
  const oneWord = AI.Tokenizer.estimate('the');
  assert.equal(oneWord, 1);
  const longWord = AI.Tokenizer.estimate('supercalifragilistic');
  assert.ok(longWord > 1);
});

test('token estimates are approximate but monotonic for clearly shorter prompts', () => {
  const AI = loadExtension().AI;
  const longText = 'Please can you write a very detailed and long explanation about how databases work in modern applications and why they matter for developers who build large systems';
  const shortText = 'Explain databases.';
  assert.ok(AI.Tokenizer.estimate(shortText) < AI.Tokenizer.estimate(longText));
});

test('provider-specific tokenizer adapters exist and apply platform heuristics', () => {
  const AI = loadExtension().AI;
  for (const p of ['chatgpt', 'gemini', 'claude', 'deepseek']) {
    const adapter = AI.Tokenizer.getProvider(p);
    assert.ok(typeof adapter.estimate === 'function');
    const est = AI.Tokenizer.estimateFor('Explain this ```js\nconst a = 1;``` at https://example.com with "quotes"', p);
    assert.ok(est > 0);
  }
  const fenced = '```js\ncode\n```';
  assert.ok(AI.Tokenizer.estimateFor(fenced, 'chatgpt') > AI.Tokenizer.estimateFor(fenced, 'deepseek'));
  const url = 'https://example.com';
  assert.ok(AI.Tokenizer.estimateFor(url, 'gemini') > AI.Tokenizer.estimateFor(url, 'deepseek'));
  const quoted = '"hello"';
  assert.ok(AI.Tokenizer.estimateFor(quoted, 'claude') > AI.Tokenizer.estimateFor(quoted, 'deepseek'));
});

test('all 7 integrated platforms map to registered local tokenizer providers (offline only)', () => {
  const AI = loadExtension().AI;
  const platforms = ['chatgpt', 'claude', 'gemini', 'aistudio', 'deepseek', 'copilot', 'perplexity'];
  for (const p of platforms) {
    assert.equal(AI.Platforms.getTokenizerProvider(p), p, 'platformRegistry tokenizer mapping for ' + p);
    assert.equal(typeof AI.Tokenizer.getProvider(p).estimate, 'function', 'provider estimate fn for ' + p);
    const n = AI.TokenEstimator.estimate('Please just write a function for 5 items.', p);
    assert.ok(n > 0 && Number.isFinite(n), 'positive offline estimate for ' + p);
  }
});

test('estimatePair computes saved tokens and percent safely', () => {
  const AI = loadExtension().AI;
  const pair = AI.TokenEstimator.estimatePair('hello world foo bar', 'hello world', null);
  assert.ok(pair.originalTokens >= pair.optimizedTokens);
  assert.equal(pair.savedTokens, pair.originalTokens - pair.optimizedTokens);
  assert.ok(pair.savedPercent >= 0);

  const empty = AI.TokenEstimator.estimatePair('', '', 'chatgpt');
  assert.equal(empty.originalTokens, 0);
  assert.equal(empty.optimizedTokens, 0);
  assert.equal(empty.savedPercent, 0);
  assert.ok(Number.isFinite(empty.savedPercent));

  const identical = AI.TokenEstimator.estimatePair('same text', 'same text', 'claude');
  assert.equal(identical.savedTokens, 0);
  assert.equal(identical.savedPercent, 0);
});

test('analyzer counts code blocks, inline code, quotes, urls, numbers and words', () => {
  const AI = loadExtension().AI;
  const a = AI.PromptAnalyzer.analyze('Explain `let x = 1` and "a quote" and ```py\nprint(2)\n``` from https://example.com with 7 points');
  assert.equal(a.codeBlocks.length, 1);
  assert.equal(a.inlineCodeCount, 1);
  assert.equal(a.quotedCount, 1);
  assert.equal(a.urls.length, 1);
  assert.ok(a.numbers.includes('7'));
  assert.ok(a.wordCount > 0);
});

test('analyzer counts filler words and phrases and flags long sentences', () => {
  const AI = loadExtension().AI;
  const a = AI.PromptAnalyzer.analyze('I think this is just really very basic. I think so too.');
  assert.ok(a.fillerWords['just'] === 1);
  assert.ok(a.fillerWords['really'] === 1);
  assert.ok(a.fillerWords['very'] === 1);
  assert.ok(a.fillerWords['i think'] >= 1);
  const long = AI.PromptAnalyzer.analyze(Array.from({ length: 25 }, (_, i) => 'word' + i).join(' ') + '.');
  assert.equal(long.longSentences.length, 1);
  assert.equal(long.longSentences[0].wordCount, 25);
});
