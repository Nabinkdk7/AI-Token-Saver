/**
 * tokenEstimator.js
 * Offline token estimation facade. Delegates to the bundled local
 * tokenizer (src/core/localTokenizer.js) and provider adapters.
 * Classic script - no modules.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});

  var DISCLAIMER = 'Offline estimate: approximate local heuristic with provider-specific adjustments, not an official model tokenizer count. Actual AI model tokens may differ.';

  var TokenEstimator = {
    DISCLAIMER: DISCLAIMER,

    estimate: function (text, platform) {
      if (typeof text !== 'string' || text.length === 0) return 0;
      if (AI.Tokenizer && typeof AI.Tokenizer.estimateFor === 'function') {
        return AI.Tokenizer.estimateFor(text, platform);
      }
      // Very small local fallback (should not normally be reached).
      return Math.ceil(text.length / 4);
    },

    estimateDetailed: function (text, platform) {
      var adapter = AI.Tokenizer && typeof AI.Tokenizer.getProvider === 'function'
        ? AI.Tokenizer.getProvider(platform)
        : null;
      return {
        tokens: this.estimate(text, platform),
        platform: platform || 'generic',
        provider: (adapter && adapter.id) || 'base',
        method: 'offline-heuristic',
        label: 'Offline estimate',
        isOfflineEstimate: true,
        disclaimer: DISCLAIMER
      };
    },

    estimatePair: function (original, optimized, platform) {
      var o = this.estimate(original, platform);
      var p = this.estimate(optimized, platform);
      var saved = o - p;
      return {
        originalTokens: o,
        optimizedTokens: p,
        savedTokens: saved,
        savedPercent: o > 0 ? Math.round((saved / o) * 1000) / 10 : 0,
        platform: platform || 'generic',
        provider: platform || 'base',
        method: 'offline-heuristic',
        label: 'Offline estimate',
        isOfflineEstimate: true,
        disclaimer: DISCLAIMER
      };
    }
  };

  AI.TokenEstimator = TokenEstimator;

})(typeof globalThis !== 'undefined' ? globalThis : window);
