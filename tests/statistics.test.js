'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadExtension, createChromeMock } = require('./helpers/loadExtension');

test('statistics are computed from real recorded events only (empty = zeros, never demo data)', () => {
  const AI = loadExtension().AI;
  const empty = AI.Statistics.compute([]);
  assert.equal(empty.totalOptimized, 0);
  assert.equal(empty.totalTokensBefore, 0);
  assert.equal(empty.totalTokensAfter, 0);
  assert.equal(empty.totalTokensSaved, 0);
  assert.equal(empty.avgReductionPercent, 0);
  assert.deepEqual(Array.from(empty.daily), []);
  assert.deepEqual(Array.from(empty.weekly), []);
  assert.deepEqual(Array.from(empty.monthly), []);
  assert.deepEqual(Object.keys(empty.byPlatform), []);
  assert.deepEqual(Array.from(empty.history), []);
  assert.equal(AI.Statistics.compute(null).totalOptimized, 0);
  assert.equal(AI.Statistics.compute(undefined).totalOptimized, 0);
});

test('statistics aggregate totals, percentages, daily/weekly/monthly, platforms and history', () => {
  const AI = loadExtension().AI;
  const day = Date.UTC(2026, 0, 15); // 2026-01-15 (Thursday, ISO week 3)
  const nextWeek = Date.UTC(2026, 0, 22); // ISO week 4
  const nextMonth = Date.UTC(2026, 1, 2); // February 2026
  const events = [
    { id: '2', timestamp: day + 3600 * 1000, platform: 'claude', mode: 'manual', originalTokens: 200, optimizedTokens: 150, savedTokens: 50, savedPercent: 25 },
    { id: '3', timestamp: nextWeek, platform: 'gemini', mode: 'automatic', originalTokens: 50, optimizedTokens: 40, savedTokens: 10, savedPercent: 20 },
    { id: '4', timestamp: nextMonth, platform: 'chatgpt', mode: 'manual', originalTokens: 80, optimizedTokens: 60, savedTokens: 20, savedPercent: 25 },
    { id: '1', timestamp: day, platform: 'chatgpt', mode: 'automatic', originalTokens: 100, optimizedTokens: 80, savedTokens: 20, savedPercent: 20 }
  ];
  const s = AI.Statistics.compute(events);
  assert.equal(s.totalOptimized, 4);
  assert.equal(s.totalTokensBefore, 430);
  assert.equal(s.totalTokensAfter, 330);
  assert.equal(s.totalTokensSaved, 100);
  assert.equal(s.avgReductionPercent, Math.round((100 / 430) * 1000) / 10);

  assert.equal(s.daily.length, 3);
  assert.equal(s.daily[0].period, '2026-01-15');
  assert.equal(s.daily[0].tokensSaved, 70);

  assert.equal(s.weekly.length, 3);
  assert.equal(s.weekly[0].period, '2026-W03');
  assert.equal(s.weekly[1].period, '2026-W04');

  assert.equal(s.monthly.length, 2);
  assert.equal(s.monthly[0].period, '2026-01');
  assert.equal(s.monthly[1].period, '2026-02');
  assert.equal(s.monthly[1].tokensSaved, 20);

  assert.equal(s.byPlatform.chatgpt.count, 2);
  assert.equal(s.byPlatform.chatgpt.totalTokensSaved, 40);
  assert.equal(s.byPlatform.claude.totalTokensSaved, 50);
  assert.equal(s.byPlatform.gemini.totalTokensSaved, 10);

  assert.equal(s.byMode.manual.count, 2);
  assert.equal(s.byMode.automatic.totalTokensSaved, 30);

  // History is newest-first by timestamp even when input array was unordered
  assert.equal(s.history[0].id, '4');
  assert.equal(s.history[3].id, '1');
});

test('statistics week keys sort chronologically across single and double digit weeks', () => {
  const AI = loadExtension().AI;
  const w3 = Date.UTC(2026, 0, 15);
  const w10 = Date.UTC(2026, 2, 5); // 2026-03-05 (ISO week 10)
  const s = AI.Statistics.compute([
    { id: 'b', timestamp: w10, platform: 'chatgpt', savedTokens: 5 },
    { id: 'a', timestamp: w3, platform: 'chatgpt', savedTokens: 3 }
  ]);
  assert.equal(s.weekly[0].period, '2026-W03');
  assert.equal(s.weekly[1].period, '2026-W10');
});

test('statistics getStats uses stored events through Storage manager', (t, done) => {
  const mock = createChromeMock({ 'ats.events': [] });
  const AI = loadExtension(undefined, mock).AI;
  AI.Statistics.getStats((s0) => {
    assert.equal(s0.totalOptimized, 0);
    AI.Storage.addEvent({ id: 'e1', timestamp: Date.now(), platform: 'gemini', mode: 'auto', originalTokens: 50, optimizedTokens: 40, savedTokens: 10, savedPercent: 20 }, () => {
      AI.Statistics.getStats((stats) => {
        assert.equal(stats.totalOptimized, 1);
        assert.equal(stats.totalTokensSaved, 10);
        assert.equal(stats.byPlatform.gemini.totalTokensSaved, 10);
        done();
      });
    });
  });
});
