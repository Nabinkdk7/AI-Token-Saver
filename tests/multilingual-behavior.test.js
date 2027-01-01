'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadExtension, SRC } = require('./helpers/loadExtension');

function loadAI() {
  return loadExtension().AI;
}

function devanagariChars(text) {
  return String(text).match(/[\u0900-\u097F]/g) || [];
}

test('multilingual: PromptAnalyzer language labels en, ne and mixed accurately', () => {
  const AI = loadAI();
  const en = AI.PromptAnalyzer.analyze('Please summarize this quarterly revenue report in three bullet points.');
  assert.equal(en.language, 'en');
  assert.equal(en.hasNepali, false);
  assert.equal(en.hasEnglish, true);

  const ne = AI.PromptAnalyzer.analyze('कृपया मेरो डेटाबेस प्रश्न सुधार गर्नुहोस् र राम्रोसँग व्याख्या गर्नुहोस्।');
  assert.equal(ne.language, 'ne');
  assert.equal(ne.hasNepali, true);
  assert.equal(ne.hasEnglish, false);

  const mixed = AI.PromptAnalyzer.analyze('कृपया just write a Python function ले सूची छान्ने र JSON मा दिनुहोस्।');
  assert.equal(mixed.language, 'mixed');
  assert.equal(mixed.hasNepali, true);
  assert.equal(mixed.hasEnglish, true);
});

test('multilingual: Devanagari characters preserved exactly through optimization and protected by validation', () => {
  const AI = loadAI();

  const pureNe = 'कृपया मेरो डेटाबेस प्रश्न सुधार गर्नुहोस् र राम्रोसँग व्याख्या गर्नुहोस्।';
  const rNe = AI.PromptOptimizer.optimizeWithValidation(pureNe, { platform: 'gemini' });
  assert.deepEqual(devanagariChars(rNe.text), devanagariChars(pureNe));
  assert.equal(rNe.text, pureNe, 'pure Nepali prose without English fillers is left intact');

  const mixed = 'कृपया just write a Python function ले सूची छान्ने। Do not use external libraries. आउटपुट JSON मा दिनुहोस्।';
  const rMix = AI.PromptOptimizer.optimizeWithValidation(mixed, { platform: 'gemini' });
  assert.equal(rMix.changed, true);
  assert.equal(rMix.reason, 'ok');
  assert.deepEqual(devanagariChars(rMix.text), devanagariChars(mixed), 'every Devanagari character survives in exact order and count');
  assert.match(rMix.text, /Do not use external libraries/);
  assert.match(rMix.text, /\bJSON\b/);
  assert.equal(rMix.validation.valid, true);

  const bt = AI.BehaviorTester.runLocalChecks(mixed, rMix.text, { platform: 'gemini' });
  assert.equal(bt.passed, true);

  // Direct validator tampering checks on Devanagari.
  const drop = AI.ValidationEngine.validate('कृपया मद्दत गर्नुहोस् र सत्य लेख्नुहोस्।', 'मद्दत गर्नुहोस् र सत्य लेख्नुहोस्।');
  assert.equal(drop.valid, false);
  assert.equal(drop.checks.devanagari, false);

  const sub = AI.ValidationEngine.validate('कृपया मद्दत गर्नुहोस्।', 'कृपया सहायता गर्नुहोस्।');
  assert.equal(sub.valid, false);
  assert.equal(sub.checks.devanagari, false);
});

test('BehaviorTester.runLocalChecks: 7 local checks pass on safe optimization and catch each tampering class', () => {
  const AI = loadAI();
  const BT = AI.BehaviorTester;

  const original = [
    'Please just write a Python function that must not mutate the input list and returns JSON in at most 100 words.',
    'Never use global state. Use `json.dumps` and see https://docs.python.org/3/library/json.html for 3 examples.',
    '```python\nimport json\ndef dump_items(items):\n    return json.dumps(items)\n```',
    '2026-03-01T10:00:00Z ERROR ERR_CACHE_FAIL failed at /srv/cache/redis.js:88:12'
  ].join('\n');

  const good = AI.PromptOptimizer.optimizeWithValidation(original, { platform: 'chatgpt' });
  const goodOpt = good.changed ? good.text : original;
  const ok = BT.runLocalChecks(original, goodOpt, { platform: 'chatgpt' });
  assert.equal(ok.checks.length, 7);
  assert.equal(ok.totalChecks, 7);
  assert.equal(ok.passed, true, 'all local checks pass on safe optimization: ' + JSON.stringify(ok.checks.filter((c) => !c.passed)));
  assert.equal(ok.passedCount, 7);
  assert.equal(ok.score, 100);
  assert.equal(ok.isLocalOnly, true);
  assert.match(ok.disclaimer, /never prove identical model behavior/);
  const ids = ok.checks.map((c) => c.id);
  for (const id of ['safety-validation', 'constraints', 'output-format', 'technical-context', 'code', 'log-integrity', 'technical-blocks']) {
    assert.ok(ids.includes(id), 'check present: ' + id);
  }

  const mutations = [
    ['dropped constraint', original.replace('must not mutate', 'mutate'), 'constraints'],
    ['dropped format/limit', original.replace('JSON', 'plain prose').replace('100 words', '100'), 'output-format'],
    ['altered code block', original.replace('def dump_items(items):', 'def dump_items(items, extra):'), 'code'],
    ['dropped log timestamp / error code', original.replace('2026-03-01T10:00:00Z', '').replace('ERR_CACHE_FAIL', ''), 'log-integrity'],
    ['dropped URL / technical number', original.replace('https://docs.python.org/3/library/json.html', 'the docs'), 'technical-context']
  ];
  for (const [label, broken, expectedId] of mutations) {
    const r = BT.runLocalChecks(original, broken, {});
    assert.equal(r.passed, false, label + ' must fail local checks');
    assert.ok(r.score < 100, label + ' lowers score');
    const failedIds = r.checks.filter((c) => !c.passed).map((c) => c.id);
    assert.ok(failedIds.includes(expectedId), label + ' flags check "' + expectedId + '" (got ' + failedIds.join(', ') + ')');
  }
});

test('BehaviorTester protocol and response comparison are controlled, local-only and never claim identical behavior', () => {
  const AI = loadAI();
  const BT = AI.BehaviorTester;
  const orig = 'Summarize this in at most 100 words without jargon.';
  const opt = 'Summarize this in <=100 words without jargon.';
  const proto = BT.buildProtocol(orig, opt, { model: 'test-model-snapshot', temperature: 0, seed: 42 });

  assert.equal(proto.sameModel, true);
  assert.equal(proto.sameSettings, true);
  assert.equal(proto.originalPrompt, orig);
  assert.equal(proto.optimizedPrompt, opt);
  assert.equal(proto.settings.temperature, 0);
  assert.equal(proto.settings.seed, 42);
  assert.equal(proto.settings.model, 'test-model-snapshot');
  assert.ok(Array.isArray(proto.steps) && proto.steps.length >= 4);
  assert.ok(proto.steps.some((s) => /ORIGINAL/.test(s)) && proto.steps.some((s) => /OPTIMIZED/.test(s)));
  assert.ok(proto.limitations.some((l) => /Different prompts can yield different responses/.test(l)));
  assert.ok(proto.limitations.some((l) => /sampling/i.test(l)));

  const text = BT.formatProtocolText(proto);
  assert.ok(text.includes('Settings to keep IDENTICAL on both runs'));
  assert.ok(text.includes('Limitations:'));
  assert.ok(text.includes('never prove identical model behavior'));

  // Empty response guard.
  const empty = BT.compareResponses(orig, opt, '', 'Some response');
  assert.equal(empty.compared, false);
  assert.equal(empty.identicalBehaviorProven, false);
  assert.ok(empty.reason.length > 0);

  const resp = 'Here is a concise summary of the report covering revenue, costs, and growth for the quarter without technical jargon.';
  const sim = BT.compareResponses(orig, opt, resp, resp, {});
  assert.equal(sim.compared, true);
  assert.equal(sim.identicalBehaviorProven, false);
  assert.equal(sim.neverProvesEquivalence, true);
  assert.equal(sim.similarityPercent, 100);
  assert.match(sim.verdictLabel, /does NOT prove identical model behavior/);
  assert.match(sim.disclaimer, /never prove identical model behavior/);

  const diff = BT.compareResponses(orig, opt, 'Revenue rose 12% to $4M with 300 new customers.', '```json\n{"error": true, "code": 500, "items": [1,2,3]}\n```', {});
  assert.equal(diff.compared, true);
  assert.equal(diff.identicalBehaviorProven, false);
  assert.equal(diff.verdict, 'different');
});

test('BehaviorTester performs zero network calls and uses no remote APIs even if network globals are trapped', () => {
  const coreDir = path.join(SRC, 'core');
  const files = [
    'localTokenizer.js',
    'tokenEstimator.js',
    'contentClassifier.js',
    'validationEngine.js',
    'promptAnalyzer.js',
    'promptOptimizer.js',
    'behaviorTester.js'
  ];

  let networkCalls = 0;
  const trap = function () {
    networkCalls++;
    throw new Error('Network access is forbidden in BehaviorTester');
  };
  function FakeXHR() { trap(); }

  const sandbox = {
    console,
    fetch: trap,
    XMLHttpRequest: FakeXHR,
    WebSocket: trap,
    sendBeacon: trap,
    chrome: {
      runtime: { sendMessage: trap },
      storage: { local: { get: trap, set: trap } }
    },
    URL,
    Date,
    Math,
    JSON,
    Promise,
    setTimeout,
    clearTimeout
  };
  sandbox.window = sandbox;
  sandbox.navigator = { sendBeacon: trap };
  vm.createContext(sandbox);
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(coreDir, f), 'utf8'), sandbox, { filename: f });
  }

  const BT = sandbox.AI.BehaviorTester;
  const PO = sandbox.AI.PromptOptimizer;
  const orig = 'Please just explain caching in at most 50 words. Never share secrets.';
  const opt = PO.optimizeWithValidation(orig).text;
  const local = BT.runLocalChecks(orig, opt);
  const proto = BT.buildProtocol(orig, opt);
  const protoText = BT.formatProtocolText(proto);
  const cmp = BT.compareResponses(orig, opt, 'Caching stores data temporarily for fast access.', 'Caching keeps hot data close for faster reads.');

  assert.equal(typeof local.passed, 'boolean');
  assert.ok(protoText.length > 100);
  assert.equal(cmp.compared, true);
  assert.equal(networkCalls, 0, 'zero network or chrome IPC calls made');
  assert.equal(typeof sandbox.fetch, 'function', 'fetch remained the trap and was never invoked');
});
