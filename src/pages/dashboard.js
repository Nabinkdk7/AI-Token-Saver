/**
 * dashboard.js
 * Renders dashboard statistics computed from recorded events.
 * Classic script - no modules.
 */
(function () {
  'use strict';

  var STORAGE = (typeof AI !== 'undefined' && AI.Storage) ? AI.Storage : null;
  var STATISTICS = (typeof AI !== 'undefined' && AI.Statistics) ? AI.Statistics : null;

  function platformLabel(id) {
    if (!id) return '-';
    if (typeof AI !== 'undefined' && AI.Platforms && typeof AI.Platforms.getLabel === 'function') {
      var label = AI.Platforms.getLabel(id);
      if (id === 'manual') return 'Manual copy-and-optimize';
      return label;
    }
    return id;
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function renderStats(stats) {
    var html = '';
    html += '<div class="dash-card">';
    html += '<h2>Total optimized prompts</h2>';
    html += '<div class="dash-total">' + esc(stats.totalOptimized) + '</div>';
    html += '<div class="dash-nums">';
    html += '<div class="dash-num"><div class="dash-label">Tokens before</div><div class="dash-value">' + esc(stats.totalTokensBefore) + '</div></div>';
    html += '<div class="dash-num"><div class="dash-label">Tokens after</div><div class="dash-value">' + esc(stats.totalTokensAfter) + '</div></div>';
    html += '<div class="dash-num"><div class="dash-label">Tokens saved</div><div class="dash-value">' + esc(stats.totalTokensSaved) + '</div></div>';
    html += '<div class="dash-num"><div class="dash-label">Avg reduction</div><div class="dash-value">' + esc(stats.avgReductionPercent) + '%</div></div>';
    html += '</div>';
    html += '</div>';

    html += '<div class="dash-card">';
    html += '<h2>Daily savings</h2>';
    if (!stats.daily || !stats.daily.length) {
      html += '<div>No data yet.</div>';
    } else {
      html += '<table class="dash-table"><thead><tr><th>Period</th><th>Tokens saved</th></tr></thead><tbody>';
      stats.daily.forEach(function (d) {
        html += '<tr><td>' + esc(d.period) + '</td><td>' + esc(d.tokensSaved) + '</td></tr>';
      });
      html += '</tbody></table>';
    }
    html += '</div>';

    html += '<div class="dash-card">';
    html += '<h2>Weekly savings</h2>';
    if (!stats.weekly || !stats.weekly.length) {
      html += '<div>No data yet.</div>';
    } else {
      html += '<table class="dash-table"><thead><tr><th>Period</th><th>Tokens saved</th></tr></thead><tbody>';
      stats.weekly.forEach(function (d) {
        html += '<tr><td>' + esc(d.period) + '</td><td>' + esc(d.tokensSaved) + '</td></tr>';
      });
      html += '</tbody></table>';
    }
    html += '</div>';

    html += '<div class="dash-card">';
    html += '<h2>Monthly savings</h2>';
    if (!stats.monthly || !stats.monthly.length) {
      html += '<div>No data yet.</div>';
    } else {
      html += '<table class="dash-table"><thead><tr><th>Period</th><th>Tokens saved</th></tr></thead><tbody>';
      stats.monthly.forEach(function (d) {
        html += '<tr><td>' + esc(d.period) + '</td><td>' + esc(d.tokensSaved) + '</td></tr>';
      });
      html += '</tbody></table>';
    }
    html += '</div>';

    // Website-wise statistics
    var platformKeys = Object.keys(stats.byPlatform || {});
    html += '<div class="dash-card">';
    html += '<h2>Website-wise statistics</h2>';
    if (!platformKeys.length) {
      html += '<div>No data yet.</div>';
    } else {
      html += '<table class="dash-table"><thead><tr><th>Platform</th><th>Optimizations</th><th>Tokens saved</th></tr></thead><tbody>';
      platformKeys.forEach(function (k) {
        var p = stats.byPlatform[k];
        html += '<tr><td>' + esc(platformLabel(p.platform || k)) + '</td><td>' + esc(p.count) + '</td><td>' + esc(p.totalTokensSaved) + '</td></tr>';
      });
      html += '</tbody></table>';
    }
    html += '</div>';

    // History
    html += '<div class="dash-card">';
    html += '<h2>Optimization history</h2>';
    if (!stats.history || !stats.history.length) {
      html += '<div>No recorded optimizations yet.</div>';
    } else {
      html += '<table class="dash-table"><thead><tr><th>When</th><th>Platform</th><th>Mode</th><th>Before</th><th>After</th><th>Saved</th><th>Reduction</th></tr></thead><tbody>';
      stats.history.forEach(function (e) {
        var when = new Date(e.timestamp || 0);
        var dateStr = isNaN(when.getTime()) ? '-' : when.toISOString().slice(0, 19).replace('T', ' ');
        html += '<tr>';
        html += '<td>' + esc(dateStr) + '</td>';
        html += '<td>' + esc(platformLabel(e.platform)) + '</td>';
        html += '<td>' + esc(e.mode || '-') + '</td>';
        html += '<td>' + esc(e.originalTokens != null ? e.originalTokens : 0) + '</td>';
        html += '<td>' + esc(e.optimizedTokens != null ? e.optimizedTokens : 0) + '</td>';
        html += '<td>' + esc(e.savedTokens != null ? e.savedTokens : 0) + '</td>';
        html += '<td>' + esc(e.savedPercent != null ? e.savedPercent : 0) + '%</td>';
        html += '</tr>';
      });
      html += '</tbody></table>';
    }
    html += '</div>';

    return html;
  }

  function applyTheme(theme) {
    var body = document.body;
    if (!body) return;
    if (theme === 'light') body.classList.add('light');
    else body.classList.remove('light');
  }

  function loadAndRender() {
    if (!STORAGE || !STATISTICS || typeof STATISTICS.getStats !== 'function') return;
    STATISTICS.getStats(function (stats) {
      var el = document.getElementById('dashboard-content');
      if (el) el.innerHTML = renderStats(stats || { totalOptimized: 0, totalTokensBefore: 0, totalTokensAfter: 0, totalTokensSaved: 0, avgReductionPercent: 0, daily: [], weekly: [], monthly: [], byPlatform: {}, history: [] });
    });
  }

  function init() {
    if (STORAGE && typeof STORAGE.getSettings === 'function') {
      STORAGE.getSettings(function (s) {
        applyTheme(s && s.theme);
      });
    }
    if (STORAGE && typeof STORAGE.onChange === 'function') {
      STORAGE.onChange(function () {
        if (STORAGE.getSettings) {
          STORAGE.getSettings(function (s) { applyTheme(s && s.theme); });
        }
        loadAndRender();
      });
    }
    var refreshBtn = document.getElementById('refresh-btn');
    if (refreshBtn) refreshBtn.addEventListener('click', loadAndRender);
    var clearBtn = document.getElementById('clear-history-btn');
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        if (!window.confirm('Delete all recorded optimization events? This cannot be undone.')) return;
        if (STORAGE && typeof STORAGE.clearEvents === 'function') {
          STORAGE.clearEvents(function () {
            loadAndRender();
          });
        }
      });
    }
    var settingsBtn = document.getElementById('open-settings-btn');
    if (settingsBtn) {
      settingsBtn.addEventListener('click', function () {
        chrome.tabs.create({ url: chrome.runtime.getURL('src/pages/settings.html') });
      });
    }
    var compareBtn = document.getElementById('open-compare-btn');
    if (compareBtn) {
      compareBtn.addEventListener('click', function () {
        chrome.tabs.create({ url: chrome.runtime.getURL('src/pages/compare.html') });
      });
    }
    loadAndRender();
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})();
