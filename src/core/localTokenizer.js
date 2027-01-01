/**
 * localTokenizer.js
 * Bundled, offline tokenizer assets and an approximate token estimator.
 * This file is a classic script (no modules) so it can be loaded by content
 * scripts, popup and tests.
 *
 * IMPORTANT: these estimates are approximate and local-only. They are not
 * exact token counts for any specific AI model.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});

  // ---------------------------------------------------------------------
  // Bundled vocabulary (local tokenizer asset)
  // ---------------------------------------------------------------------
  var VOCAB = {
    // English common words
    "the": 1, "a": 1, "an": 1, "is": 1, "are": 1, "was": 1, "were": 1,
    "be": 1, "been": 1, "to": 1, "of": 1, "in": 1, "on": 1, "for": 1,
    "with": 1, "and": 1, "or": 1, "but": 1, "not": 1, "you": 1, "your": 1,
    "it": 1, "this": 1, "that": 1, "these": 1, "those": 1, "i": 1,
    "we": 1, "they": 1, "he": 1, "she": 1, "can": 1, "could": 1,
    "should": 1, "would": 1, "will": 1, "do": 1, "does": 1, "did": 1,
    "have": 1, "has": 1, "please": 1, "make": 1, "get": 1, "use": 1,
    "need": 1, "want": 1, "help": 1, "write": 1, "create": 1, "explain": 1,
    "code": 1, "function": 1, "return": 1, "if": 1, "then": 1, "else": 1,
    "for": 1, "while": 1, "new": 1, "var": 1, "const": 1, "let": 1,
    "true": 1, "false": 1, "null": 1, "import": 1, "export": 1, "class": 1,
    "extends": 1, "from": 1, "type": 1, "string": 1, "number": 1,
    "error": 1, "data": 1, "result": 1, "output": 1, "input": 1, "value": 1,
    "list": 1, "array": 1, "object": 1, "text": 1, "prompt": 1, "tokens": 1,
    "save": 1, "reduce": 1, "less": 1, "meaning": 1, "original": 1,
    "optimized": 1, "platform": 1, "mode": 1, "auto": 1, "manual": 1,
    "both": 1, "dark": 1, "light": 1, "theme": 1, "settings": 1,
    "dashboard": 1, "history": 1, "estimate": 1, "approx": 1, "offline": 1,
    "api": 1, "key": 1, "free": 1, "account": 1, "local": 1, "store": 1,
    // Nepali (Devanagari) common words
    "\u092e": 1, "\u092e\u093e": 1, "\u0932\u0947": 1, "\u0915\u094b": 1,
    "\u0939\u094b": 1, "\u0928\u093f": 1, "\u092a\u0928\u093f": 1,
    "\u0938\u092e\u094d": 1, "\u092d\u0947\u0930": 1, "\u0917\u0930\u094d\u0926\u093e": 1,
    "\u091a\u093e\u0936\u093f\u0928\u094d\u091b": 1, "\u092c\u0928\u093e": 1,
    "\u0915\u093e\u091f\u0928": 1, "\u091c\u093e\u091a": 1, "\u092a\u093e\u0920": 1,
    "\u0935\u093e\u0915\u094d": 1, "\u0935\u093e\u0915\u094d\u0935": 1,
    "\u092a\u094d\u0930\u0936\u094d\u092f": 1, "\u092a\u094d\u0930\u0936\u094d\u092f\u0902": 1,
    "\u0915\u094b\u0921": 1, "\u0915\u094b\u0921\u0915\u094d": 1, "\u092a\u0941\u0932": 1,
    "\u092a\u0941\u0932\u0915\u094d": 1, "\u0924\u094b\u0915\u094b": 1,
    "\u092a\u094d\u0930\u0936\u094d\u092f\u0938\u094d": 1, "\u092a\u094d\u0930\u0936\u094d\u092f\u0938\u094d\u0915": 1
  };

  var VOCAB_SET = {};
  Object.keys(VOCAB).forEach(function (w) { VOCAB_SET[w] = true; });

  function isWhitespace(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\u00a0';
  }

  /**
   * Approximate offline token estimation.
   * Strategy: split the text into "words" (letters/numbers runs) and
   * individual non-whitespace characters. Vocabulary words count as 1
   * token; unknown words count ceil(length / 4) tokens; each
   * non-whitespace punctuation/symbol counts as 1 token.
   */
  function estimateTokens(text) {
    if (typeof text !== 'string' || text.length === 0) return 0;
    var tokens = [];
    var re = /[\p{L}\p{N}]+/gu;
    var last = 0;
    var m;
    while ((m = re.exec(text)) !== null) {
      var between = text.substring(last, m.index);
      for (var i = 0; i < between.length; i++) {
        if (!isWhitespace(between.charAt(i))) tokens.push(between.charAt(i));
      }
      tokens.push(m[0]);
      last = m.index + m[0].length;
    }
    var rest = text.substring(last);
    for (var j = 0; j < rest.length; j++) {
      if (!isWhitespace(rest.charAt(j))) tokens.push(rest.charAt(j));
    }
    var count = 0;
    for (var k = 0; k < tokens.length; k++) {
      var t = tokens[k];
      if (VOCAB_SET[t]) {
        count += 1;
      } else {
        count += Math.max(1, Math.ceil(t.length / 4));
      }
    }
    return count;
  }

  // ---------------------------------------------------------------------
  // Provider-specific tokenizer adapters (heuristic wrappers)
  // ---------------------------------------------------------------------
  var BASE_ADAPTER = { estimate: estimateTokens };

  function countMatches(text, re) {
    if (!text) return 0;
    var m = text.match(re);
    return m ? m.length : 0;
  }

  var PROVIDERS = {
    chatgpt: {
      id: 'chatgpt',
      estimate: function (text) {
        var est = BASE_ADAPTER.estimate(text);
        // ChatGPT-style adapters give code blocks a higher token weight.
        var fences = countMatches(text, /```/g);
        return est + fences;
      }
    },
    gemini: {
      id: 'gemini',
      estimate: function (text) {
        var est = BASE_ADAPTER.estimate(text);
        // Gemini-style adapters give URLs a higher token weight.
        var urls = countMatches(text, /https?:\/\//g);
        return est + urls;
      }
    },
    claude: {
      id: 'claude',
      estimate: function (text) {
        var est = BASE_ADAPTER.estimate(text);
        // Claude-style adapters treat code fences and quotes as heavier.
        var fences = countMatches(text, /```/g);
        var quotes = countMatches(text, /["']/g);
        return est + fences + quotes;
      }
    },
    deepseek: {
      id: 'deepseek',
      estimate: function (text) {
        // DeepSeek adapter uses the base local estimator.
        return BASE_ADAPTER.estimate(text);
      }
    },
    aistudio: {
      id: 'aistudio',
      estimate: function (text) {
        // Google-family heuristic (same local URL weighting family as Gemini).
        return PROVIDERS.gemini.estimate(text);
      }
    },
    copilot: {
      id: 'copilot',
      estimate: function (text) {
        // OpenAI-family style code fence weighting heuristic for Copilot.
        var est = BASE_ADAPTER.estimate(text);
        var fences = countMatches(text, /```/g);
        return est + fences;
      }
    },
    perplexity: {
      id: 'perplexity',
      estimate: function (text) {
        // Perplexity mixes frontier models; use base local estimate plus
        // citation URL weighting.
        var est = BASE_ADAPTER.estimate(text);
        var urls = countMatches(text, /https?:\/\//g);
        return est + Math.floor(urls / 2);
      }
    }
  };

  // ---------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------
  AI.Tokenizer = {
    estimate: estimateTokens,
    estimateFor: function (text, platform) {
      var adapter = PROVIDERS[platform] || BASE_ADAPTER;
      return adapter.estimate(text);
    },
    getProvider: function (platform) {
      return PROVIDERS[platform] || BASE_ADAPTER;
    },
    isVocabularyWord: function (w) {
      return !!VOCAB_SET[w];
    }
  };

})(typeof globalThis !== 'undefined' ? globalThis : window);
