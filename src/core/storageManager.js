/**
 * storageManager.js
 * chrome.storage.local wrapper with a small settings/event schema.
 * Prompts are never stored unless the user explicitly enables
 * "storePrompts". Only aggregate statistics are stored by default.
 * Classic script - no modules.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});

  var SETTINGS_KEY = 'ats.settings';
  var EVENTS_KEY = 'ats.events';

  var DEFAULT_SETTINGS = {
    mode: 'auto',           // 'auto' | 'manual' | 'both'
    autoDebounceMs: 600,
    autoSuggest: true,
    showComparison: true,
    storePrompts: false,
    compressLogs: false,    // opt-in only: plain log-line space compression (never stack traces)
    theme: 'dark',
    enabled: true
  };

  function hasChromeStorage() {
    return typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.local;
  }

  function getChromeStorage() {
    return hasChromeStorage() ? chrome.storage.local : null;
  }

  function isSafeKey(k) {
    return k !== '__proto__' && k !== 'constructor' && k !== 'prototype';
  }

  function mergeSettings(a) {
    var out = {};
    for (var k in DEFAULT_SETTINGS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_SETTINGS, k) && isSafeKey(k)) out[k] = DEFAULT_SETTINGS[k];
    }
    if (a && typeof a === 'object') {
      for (var k2 in a) {
        if (Object.prototype.hasOwnProperty.call(a, k2) && isSafeKey(k2)) out[k2] = a[k2];
      }
    }
    return out;
  }

  function toArray(keys) {
    if (keys === undefined || keys === null) return [];
    if (Array.isArray(keys)) return keys;
    return [keys];
  }

  var Storage = {
    get: function (keys, callback) {
      if (typeof callback !== 'function') throw new Error('Storage.get requires a callback');
      var s = getChromeStorage();
      if (!s) {
        callback({});
        return;
      }
      s.get(toArray(keys), function (res) {
        callback(res || {});
      });
    },

    set: function (items, callback) {
      var s = getChromeStorage();
      if (!s) {
        if (callback) callback();
        return;
      }
      s.set(items, function () {
        if (callback) callback();
      });
    },

    remove: function (keys, callback) {
      var s = getChromeStorage();
      if (!s) {
        if (callback) callback();
        return;
      }
      s.remove(toArray(keys), function () {
        if (callback) callback();
      });
    },

    getSettings: function (callback) {
      var self = this;
      this.get([SETTINGS_KEY], function (res) {
        callback(mergeSettings(res && res[SETTINGS_KEY]));
      });
    },

    saveSettings: function (settings, callback) {
      var merged = mergeSettings(settings);
      this.set({ [SETTINGS_KEY]: merged }, function () {
        if (callback) callback(merged);
      });
    },

    // Partial update: merges patch on top of currently stored settings so
    // toggling one flag (e.g. master switch enabled) preserves all others.
    updateSettings: function (patch, callback) {
      var self = this;
      this.getSettings(function (current) {
        var next = {};
        for (var k in current) {
          if (Object.prototype.hasOwnProperty.call(current, k)) next[k] = current[k];
        }
        if (patch && typeof patch === 'object') {
          for (var k2 in patch) {
            if (Object.prototype.hasOwnProperty.call(patch, k2) && isSafeKey(k2)) next[k2] = patch[k2];
          }
        }
        self.saveSettings(next, function (saved) {
          if (callback) callback(saved);
        });
      });
    },

    getEvents: function (callback) {
      var self = this;
      this.get([EVENTS_KEY], function (res) {
        callback((res && res[EVENTS_KEY]) || []);
      });
    },

    addEvent: function (event, callback) {
      var self = this;
      this.getEvents(function (list) {
        list.push(event);
        self.set({ [EVENTS_KEY]: list }, function () {
          if (callback) callback(event);
        });
      });
    },

    removeEvent: function (id, callback) {
      var self = this;
      this.getEvents(function (list) {
        var filtered = list.filter(function (e) {
          return !(e && e.id === id);
        });
        self.set({ [EVENTS_KEY]: filtered }, function () {
          if (callback) callback(filtered);
        });
      });
    },

    clearEvents: function (callback) {
      this.set({ [EVENTS_KEY]: [] }, function () {
        if (callback) callback();
      });
    },

    clearAll: function (callback) {
      this.remove([SETTINGS_KEY, EVENTS_KEY], function () {
        if (callback) callback();
      });
    },

    onChange: function (listener) {
      var onChanged = null;
      if (typeof chrome !== 'undefined' && chrome && chrome.storage && chrome.storage.onChanged &&
          typeof chrome.storage.onChanged.addListener === 'function') {
        onChanged = chrome.storage.onChanged;
      } else {
        var s = getChromeStorage();
        if (s && s.onChanged && typeof s.onChanged.addListener === 'function') onChanged = s.onChanged;
      }
      if (onChanged) {
        onChanged.addListener(listener);
        return function () {
          if (typeof onChanged.removeListener === 'function') onChanged.removeListener(listener);
        };
      }
      return function () {};
    }
  };

  AI.Storage = Storage;

})(typeof globalThis !== 'undefined' ? globalThis : window);
