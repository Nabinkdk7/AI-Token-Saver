/**
 * aiStudioAdapter.js
 * Dedicated adapter for Google AI Studio (https://aistudio.google.com/).
 * Targets Angular material prompt textareas (ms-prompt-input wrapper family)
 * and prompt-labeled editors; never touches model/system-setting fields.
 * Classic script - no modules.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});
  var WA = AI.WebsiteAdapters || (AI.WebsiteAdapters = { adapters: {} });
  if (!WA.adapters) WA.adapters = {};

  var adapter = WA.createAdapter({
    id: 'aistudio',
    name: 'Google AI Studio',
    hosts: ['aistudio.google.com'],
    selectors: [
      'ms-prompt-input-wrapper textarea',
      'ms-prompt-input textarea',
      '#prompt-textarea',
      'textarea[aria-label*="prompt"]',
      'textarea[placeholder*="Type"]',
      'div[contenteditable="true"][role="textbox"]'
    ],
    positiveLabels: /\b(prompt|type something|start typing|enter prompt|message|ask)\b/i,
    negativeLabels: /\b(search|filter|system instruction name|rename|api key|email|password|temperature|model name)\b/i,
    minScore: 35,
    allowUnlabeledTextarea: false,
    allowUnlabeledContenteditable: false,
    notes: 'Uses prompt-labeled textarea / ms-prompt-input heuristics. Unlabeled side-panel fields (system instructions, schema editors) are intentionally not auto-modified without prompt labels.'
  });

  WA.register(adapter);
})(typeof globalThis !== 'undefined' ? globalThis : window);
