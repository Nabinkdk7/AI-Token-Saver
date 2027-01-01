/**
 * copilotAdapter.js
 * Dedicated adapter for Microsoft Copilot (https://copilot.microsoft.com/).
 * Targets #userInput / prompt textareas (which may use name="searchbox" as part
 * of Copilot's composer component) and contenteditable variants.
 * Classic script - no modules.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});
  var WA = AI.WebsiteAdapters || (AI.WebsiteAdapters = { adapters: {} });
  if (!WA.adapters) WA.adapters = {};

  var adapter = WA.createAdapter({
    id: 'copilot',
    name: 'Microsoft Copilot',
    hosts: ['copilot.microsoft.com'],
    selectors: [
      '#userInput',
      'textarea[placeholder*="Ask me anything"]',
      'textarea[placeholder*="Copilot"]',
      'textarea[placeholder*="Message"]',
      'div[contenteditable="true"][role="textbox"]',
      'textarea[name="searchbox"]'
    ],
    positiveLabels: /\b(ask me anything|ask a question|ask copilot|message copilot|ask|message|prompt|type your message)\b/i,
    negativeLabels: /\b(search history|filter|rename|conversation name|email|password)\b/i,
    minScore: 35,
    allowUnlabeledTextarea: true,
    allowUnlabeledContenteditable: true,
    notes: 'Recognizes Copilot composer textarea (#userInput / name="searchbox" with Ask placeholder) and contenteditable editors.'
  });

  WA.register(adapter);
})(typeof globalThis !== 'undefined' ? globalThis : window);
