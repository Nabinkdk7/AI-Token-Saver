/**
 * chatgptAdapter.js
 * Dedicated adapter for ChatGPT (https://chatgpt.com/).
 * Handles both textarea composers and contenteditable rich editors
 * (e.g. ProseMirror-style #prompt-textarea). Classic script - no modules.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});
  var WA = AI.WebsiteAdapters || (AI.WebsiteAdapters = { adapters: {} });
  if (!WA.adapters) WA.adapters = {};

  var adapter = WA.createAdapter({
    id: 'chatgpt',
    name: 'ChatGPT',
    hosts: ['chatgpt.com'],
    selectors: [
      '#prompt-textarea',
      'div.ProseMirror[contenteditable="true"]',
      'div[contenteditable="true"][data-lexical-editor="true"]',
      'div[contenteditable="true"][role="textbox"]',
      'textarea[placeholder*="ChatGPT"]',
      'textarea[placeholder*="Ask"]',
      'textarea[data-id^="root"]'
    ],
    positiveLabels: /\b(message chatgpt|ask anything|ask a question|message|prompt|write a message|send a message)\b/i,
    negativeLabels: /\b(search|filter|rename|chat title|email|password)\b/i,
    minScore: 35,
    allowUnlabeledTextarea: true,
    allowUnlabeledContenteditable: true,
    notes: 'Supports #prompt-textarea as textarea or contenteditable rich editor, with label-based fallback. Insertion uses native value setter or insertText editing pipeline.'
  });

  WA.register(adapter);
})(typeof globalThis !== 'undefined' ? globalThis : window);
