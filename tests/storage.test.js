'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadExtension, createChromeMock } = require('./helpers/loadExtension');

test('storage manager saves and retrieves settings via chrome.storage.local', (t, done) => {
  const mock = createChromeMock();
  const AI = loadExtension(undefined, mock).AI;
  AI.Storage.getSettings((s) => {
    assert.equal(s.mode, 'auto'); // default
    assert.equal(s.storePrompts, false); // privacy-first default
    assert.equal(s.theme, 'dark');
    assert.equal(s.enabled, true);
    s.mode = 'both';
    s.storePrompts = true;
    AI.Storage.saveSettings(s, () => {
      AI.Storage.getSettings((s2) => {
        assert.equal(s2.mode, 'both');
        assert.equal(s2.storePrompts, true);
        done();
      });
    });
  });
});

test('partial settings merge with defaults and persist across VM reloads sharing storage', (t, done) => {
  const mock = createChromeMock();
  const first = loadExtension(undefined, mock).AI;
  first.Storage.saveSettings({ mode: 'manual' }, () => {
    const second = loadExtension(undefined, mock).AI;
    second.Storage.getSettings((s) => {
      assert.equal(s.mode, 'manual');
      assert.equal(s.autoDebounceMs, 600);
      assert.equal(s.autoSuggest, true);
      assert.equal(s.storePrompts, false);
      done();
    });
  });
});

test('storage manager stores events and does not include prompt text by default', (t, done) => {
  const mock = createChromeMock();
  const AI = loadExtension(undefined, mock).AI;
  const ev = { id: 'e1', timestamp: 1, platform: 'chatgpt', originalTokens: 10, optimizedTokens: 8, savedTokens: 2, savedPercent: 20 };
  AI.Storage.addEvent(ev, () => {
    AI.Storage.getEvents((list) => {
      assert.equal(list.length, 1);
      assert.equal(list[0].originalText, undefined);
      assert.equal(list[0].optimizedText, undefined);
      assert.equal(list[0].savedTokens, 2);
      done();
    });
  });
});

test('storage manager supports removeEvent, clearEvents and clearAll', (t, done) => {
  const mock = createChromeMock({ 'ats.settings': { mode: 'manual' } });
  const AI = loadExtension(undefined, mock).AI;
  AI.Storage.addEvent({ id: 'a', timestamp: 1 }, () => {
    AI.Storage.addEvent({ id: 'b', timestamp: 2 }, () => {
      AI.Storage.removeEvent('a', () => {
        AI.Storage.getEvents((list) => {
          assert.equal(list.length, 1);
          assert.equal(list[0].id, 'b');
          AI.Storage.clearEvents(() => {
            AI.Storage.getEvents((list2) => {
              assert.equal(list2.length, 0);
              AI.Storage.clearAll(() => {
                assert.deepEqual(Object.keys(mock._store), []);
                done();
              });
            });
          });
        });
      });
    });
  });
});

test('storage onChange notifies subscribers and supports unsubscribe', () => {
  const mock = createChromeMock();
  const AI = loadExtension(undefined, mock).AI;
  let calls = 0;
  const unsub = AI.Storage.onChange((changes) => {
    calls++;
    assert.ok(changes && typeof changes === 'object');
  });
  AI.Storage.set({ foo: 1 }, () => {});
  assert.equal(calls, 1);
  unsub();
  AI.Storage.set({ foo: 2 }, () => {});
  assert.equal(calls, 1);
});

test('storage methods without chrome.storage degrade gracefully instead of throwing', (t, done) => {
  const ctx = loadExtension(); // chrome mock exists
  // Simulate an environment with no chrome.storage by loading into a bare sandbox
  const vm = require('node:vm');
  const fs = require('node:fs');
  const path = require('node:path');
  const sandbox = { console };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'storageManager.js'), 'utf8'), sandbox);
  sandbox.AI.Storage.getSettings((s) => {
    assert.equal(s.mode, 'auto');
    sandbox.AI.Storage.getEvents((events) => {
      assert.deepEqual(Array.from(events), []);
      done();
    });
  });
  assert.ok(ctx.AI);
});
