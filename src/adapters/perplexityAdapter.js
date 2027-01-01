/**
 * perplexityAdapter.js
 * Dedicated adapter for Perplexity (https://www.perplexity.ai/ and https://perplexity.ai/).
 * Targets main "Ask anything" / "Ask a follow-up" textareas and contenteditable editors.
 * Classic script - no modules.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});
  var WA = AI.WebsiteAdapters || (AI.WebsiteAdapters = { adapters: {} });
  if (!WA.adapters) WA.adapters = {};

  var adapter = WA.createAdapter({
    id: 'perplexity',
    name: 'Perplexity',
    hosts: ['perplexity.ai'],
    selectors: [
      '#ask-input',
      'textarea[placeholder*="Ask anything"]',
      'textarea[placeholder*="follow-up"]',
      'textarea[placeholder*="Ask"]',
      'div[contenteditable="true"][role="textbox"]',
      '[contenteditable="true"][data-placeholder*="Ask"]'
    ],
    positiveLabels: /\b(ask anything|ask a follow[- ]?up|ask a question|ask perplexity|ask|message|prompt)\b/i,
    negativeLabels: /\b(search threads|search library|filter|rename|email|password)\b/i,
    minScore: 35,
    allowUnlabeledTextarea: false,
    allowUnlabeledContenteditable: false,
    notes: 'Targets Ask anything / follow-up composer by label and role; excludes library/search inputs.'
  });

  WA.register(adapter);
})(typeof globalThis !== 'undefined' ? globalThis : window);
