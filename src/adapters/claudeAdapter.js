/**
 * claudeAdapter.js
 * Dedicated adapter for Claude (https://claude.ai/).
 * Targets Claude's ProseMirror contenteditable composer and legacy textarea
 * fallback, excluding project-search and settings inputs.
 * Classic script - no modules.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});
  var WA = AI.WebsiteAdapters || (AI.WebsiteAdapters = { adapters: {} });
  if (!WA.adapters) WA.adapters = {};

  var adapter = WA.createAdapter({
    id: 'claude',
    name: 'Claude',
    hosts: ['claude.ai'],
    selectors: [
      'div.ProseMirror[contenteditable="true"]',
      'fieldset [contenteditable="true"]',
      'div[contenteditable="true"][role="textbox"]',
      'textarea[placeholder*="Claude"]',
      'textarea[placeholder*="help"]'
    ],
    positiveLabels: /\b(how can i help|message claude|reply to claude|write a message|message|prompt|reply)\b/i,
    negativeLabels: /\b(search|filter|project description|chat name|rename|title|email|password)\b/i,
    minScore: 35,
    allowUnlabeledTextarea: true,
    allowUnlabeledContenteditable: true,
    notes: 'Supports Claude contenteditable ProseMirror composer (and textarea variants). Never touches project/settings forms.'
  });

  WA.register(adapter);
})(typeof globalThis !== 'undefined' ? globalThis : window);
