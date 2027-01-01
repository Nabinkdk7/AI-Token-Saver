/**
 * deepseekAdapter.js
 * Dedicated adapter for DeepSeek chat (https://chat.deepseek.com/).
 * Manifest content-script injection is scoped to chat.deepseek.com only;
 * matches() also recognizes deepseek.com family hosts for labelling.
 * Classic script - no modules.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});
  var WA = AI.WebsiteAdapters || (AI.WebsiteAdapters = { adapters: {} });
  if (!WA.adapters) WA.adapters = {};

  var adapter = WA.createAdapter({
    id: 'deepseek',
    name: 'DeepSeek',
    hosts: ['deepseek.com'],
    selectors: [
      '#chat-input',
      'textarea[placeholder*="DeepSeek"]',
      'textarea[placeholder*="Message"]',
      'div[contenteditable="true"][role="textbox"]'
    ],
    positiveLabels: /\b(message deepseek|message|ask|prompt|send a message)\b/i,
    negativeLabels: /\b(search|filter|rename|chat name|email|password)\b/i,
    minScore: 35,
    allowUnlabeledTextarea: true,
    allowUnlabeledContenteditable: true,
    notes: 'Targets the main chat composer (#chat-input textarea) with label heuristics. Auto-injection runs on chat.deepseek.com.'
  });

  WA.register(adapter);
})(typeof globalThis !== 'undefined' ? globalThis : window);
