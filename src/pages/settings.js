/**
 * settings.js
 * Settings page logic: load and persist settings to chrome.storage.local.
 * Classic script - no modules.
 */
(function () {
  'use strict';

  var STORAGE = (typeof AI !== 'undefined' && AI.Storage) ? AI.Storage : null;
  var settings = null;

  function applyTheme(theme) {
    var body = document.body;
    if (theme === 'light') body.classList.add('light');
    else body.classList.remove('light');
  }

  function populateUI(s) {
    var mode = s.mode || 'auto';
    var radios = document.querySelectorAll('input[name="mode"]');
    for (var i = 0; i < radios.length; i++) {
      radios[i].checked = (radios[i].value === mode);
    }
    var themeRadios = document.querySelectorAll('input[name="theme"]');
    for (var j = 0; j < themeRadios.length; j++) {
      themeRadios[j].checked = (themeRadios[j].value === (s.theme || 'dark'));
    }
    document.getElementById('autoSuggestToggle').checked = s.autoSuggest !== false;
    document.getElementById('showComparisonToggle').checked = s.showComparison !== false;
    document.getElementById('storePromptsToggle').checked = s.storePrompts === true;
    var compressToggle = document.getElementById('compressLogsToggle');
    if (compressToggle) compressToggle.checked = s.compressLogs === true;
    document.getElementById('enabledToggle').checked = s.enabled !== false;
    document.getElementById('debounceInput').value = s.autoDebounceMs || 600;
    applyTheme(s.theme || 'dark');
  }

  function flashStatus(text) {
    var el = document.getElementById('save-status');
    if (!el) return;
    el.textContent = text;
    setTimeout(function () {
      if (el.textContent === text) el.textContent = '';
    }, 2000);
  }

  function collectAndSave() {
    var patch = {};
    var modeEl = document.querySelector('input[name="mode"]:checked');
    if (modeEl) patch.mode = modeEl.value;
    var themeEl = document.querySelector('input[name="theme"]:checked');
    if (themeEl) patch.theme = themeEl.value;
    patch.autoSuggest = document.getElementById('autoSuggestToggle').checked;
    patch.showComparison = document.getElementById('showComparisonToggle').checked;
    patch.storePrompts = document.getElementById('storePromptsToggle').checked;
    var compressEl = document.getElementById('compressLogsToggle');
    if (compressEl) patch.compressLogs = compressEl.checked === true;
    patch.enabled = document.getElementById('enabledToggle').checked;
    var debounce = parseInt(document.getElementById('debounceInput').value, 10);
    if (!isNaN(debounce) && debounce >= 100 && debounce <= 5000) patch.autoDebounceMs = debounce;

    if (STORAGE && typeof STORAGE.updateSettings === 'function') {
      STORAGE.updateSettings(patch, function (saved) {
        settings = saved || Object.assign({}, settings || {}, patch);
        applyTheme(settings.theme || 'dark');
        flashStatus('Settings saved');
      });
      return;
    }
    settings = Object.assign({}, settings || {}, patch);
    if (STORAGE && typeof STORAGE.saveSettings === 'function') {
      STORAGE.saveSettings(settings, function () {
        applyTheme(settings.theme || 'dark');
        flashStatus('Settings saved');
      });
    }
  }

  function init() {
    if (STORAGE && typeof STORAGE.getSettings === 'function') {
      STORAGE.getSettings(function (s) {
        settings = s || {};
        populateUI(settings);
      });
    }

    var modeRadios = document.querySelectorAll('input[name="mode"]');
    for (var i = 0; i < modeRadios.length; i++) modeRadios[i].addEventListener('change', collectAndSave);
    var themeRadios = document.querySelectorAll('input[name="theme"]');
    for (var j = 0; j < themeRadios.length; j++) themeRadios[j].addEventListener('change', collectAndSave);

    var ids = ['autoSuggestToggle', 'showComparisonToggle', 'storePromptsToggle', 'compressLogsToggle', 'enabledToggle'];
    ids.forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('change', collectAndSave);
    });
    var deb = document.getElementById('debounceInput');
    if (deb) deb.addEventListener('change', collectAndSave);

    var clearHist = document.getElementById('clear-history-btn');
    if (clearHist) {
      clearHist.addEventListener('click', function () {
        if (!window.confirm('Clear recorded optimization statistics?')) return;
        if (STORAGE) STORAGE.clearEvents(function () { flashStatus('History cleared'); });
      });
    }

    var clearAll = document.getElementById('clear-all-btn');
    if (clearAll) {
      clearAll.addEventListener('click', function () {
        if (!window.confirm('Delete all local data and reset settings to defaults?')) return;
        if (STORAGE && typeof STORAGE.clearAll === 'function') {
          STORAGE.clearAll(function () {
            if (STORAGE && typeof STORAGE.getSettings === 'function') {
              STORAGE.getSettings(function (s) {
                settings = s || {};
                populateUI(settings);
              });
            }
            flashStatus('Local data deleted and settings reset');
          });
        }
      });
    }

    var dashBtn = document.getElementById('open-dashboard-btn');
    if (dashBtn) {
      dashBtn.addEventListener('click', function () {
        chrome.tabs.create({ url: chrome.runtime.getURL('src/pages/dashboard.html') });
      });
    }
    var compareBtn = document.getElementById('open-compare-btn');
    if (compareBtn) {
      compareBtn.addEventListener('click', function () {
        chrome.tabs.create({ url: chrome.runtime.getURL('src/pages/compare.html') });
      });
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})();
