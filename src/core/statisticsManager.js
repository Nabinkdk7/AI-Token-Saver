/**
 * statisticsManager.js
 * Computes all dashboard statistics from recorded optimization events.
 * All values are derived from actual events - no demo data.
 * Classic script - no modules.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});

  function round1(x) {
    return Math.round(x * 10) / 10;
  }

  // ISO-8601 week key (e.g. "2026-W52").
  function weekKey(date) {
    var d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
    var dayNum = (d.getUTCDay() + 6) % 7; // Monday = 0
    d.setUTCDate(d.getUTCDate() - dayNum + 3); // move to this week's Thursday
    var firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
    firstThursday.setUTCDate(firstThursday.getUTCDate() - ((firstThursday.getUTCDay() + 6) % 7));
    var week = 1 + Math.round((d.getTime() - firstThursday.getTime()) / (7 * 24 * 3600 * 1000));
    return d.getUTCFullYear() + '-W' + (week < 10 ? '0' : '') + week;
  }

  function compute(events) {
    events = Array.isArray(events) ? events : [];
    var stats = {
      totalOptimized: events.length,
      totalTokensBefore: 0,
      totalTokensAfter: 0,
      totalTokensSaved: 0,
      avgReductionPercent: 0,
      daily: [],
      weekly: [],
      monthly: [],
      byPlatform: {},
      byMode: {},
      history: events.slice().sort(function (a, b) {
        return (b.timestamp || 0) - (a.timestamp || 0);
      })
    };

    var days = {};
    var weeks = {};
    var months = {};

    events.forEach(function (e) {
      var before = typeof e.originalTokens === 'number' ? e.originalTokens : 0;
      var after = typeof e.optimizedTokens === 'number' ? e.optimizedTokens : 0;
      var saved = (typeof e.savedTokens === 'number') ? e.savedTokens : (before - after);

      stats.totalTokensBefore += before;
      stats.totalTokensAfter += after;
      stats.totalTokensSaved += saved;

      var ts = typeof e.timestamp === 'number' ? e.timestamp : Date.now();
      var d = new Date(ts);
      var dk = d.toISOString().slice(0, 10);
      days[dk] = (days[dk] || 0) + saved;
      var wk = weekKey(d);
      weeks[wk] = (weeks[wk] || 0) + saved;
      var mk = d.toISOString().slice(0, 7);
      months[mk] = (months[mk] || 0) + saved;

      if (e.platform) {
        var p = stats.byPlatform[e.platform] || (stats.byPlatform[e.platform] = {
          platform: e.platform, count: 0, totalTokensBefore: 0, totalTokensAfter: 0, totalTokensSaved: 0
        });
        p.count++;
        p.totalTokensBefore += before;
        p.totalTokensAfter += after;
        p.totalTokensSaved += saved;
      }
      if (e.mode) {
        var md = stats.byMode[e.mode] || (stats.byMode[e.mode] = { mode: e.mode, count: 0, totalTokensSaved: 0 });
        md.count++;
        md.totalTokensSaved += saved;
      }
    });

    Object.keys(days).sort().forEach(function (k) {
      stats.daily.push({ period: k, tokensSaved: days[k] });
    });
    Object.keys(weeks).sort().forEach(function (k) {
      stats.weekly.push({ period: k, tokensSaved: weeks[k] });
    });
    Object.keys(months).sort().forEach(function (k) {
      stats.monthly.push({ period: k, tokensSaved: months[k] });
    });

    if (stats.totalTokensBefore > 0) {
      stats.avgReductionPercent = round1((stats.totalTokensSaved / stats.totalTokensBefore) * 100);
    }

    return stats;
  }

  var Statistics = {
    compute: compute,
    getStats: function (callback) {
      var Storage = (typeof AI !== 'undefined' && AI.Storage) ? AI.Storage : null;
      if (!Storage || typeof Storage.getEvents !== 'function') {
        if (callback) callback(compute([]));
        return;
      }
      Storage.getEvents(function (events) {
        var s = compute(events);
        if (callback) callback(s);
      });
    }
  };

  AI.Statistics = Statistics;

})(typeof globalThis !== 'undefined' ? globalThis : window);
