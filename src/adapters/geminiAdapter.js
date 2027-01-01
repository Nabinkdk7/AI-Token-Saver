/**
 * geminiAdapter.js
 * Dedicated adapter for Google Gemini (https://gemini.google.com/).
 * Targets Gemini's Quill-style rich text editor (.ql-editor contenteditable)
 * and textarea variants, avoiding sidebar/search boxes.
 * Classic script - no modules.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});
  var WA = AI.WebsiteAdapters || (AI.WebsiteAdapters = { adapters: {} });
  if (!WA.adapters) WA.adapters = {};

  var adapter = WA.createAdapter({
    id: 'gemini',
    name: 'Google Gemini',
    hosts: ['gemini.google.com'],
    selectors: [
      '.ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"]',
      'rich-textarea textarea',
      'div[contenteditable="true"][role="textbox"]',
      'textarea[placeholder*="prompt"]',
      'textarea[placeholder*="Gemini"]'
    ],
    positiveLabels: /\b(enter a prompt|ask gemini|ask anything|prompt|message gemini|message|ask)\b/i,
    negativeLabels: /\b(search|filter|rename|conversation title|email|password)\b/i,
    minScore: 35,
    allowUnlabeledTextarea: true,
    allowUnlabeledContenteditable: true,
    notes: 'Supports Gemini rich-textarea / Quill contenteditable editor and textarea fallback. Insertion preserves rich-editor input events.'
  });

  WA.register(adapter);
})(typeof globalThis !== 'undefined' ? globalThis : window);
