/**
 * promptAnalyzer.js
 * Static analysis of a prompt: structure, fillers, duplicates,
 * long sentences and language detection.
 * Classic script - no modules.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});

  // Words that are usually removable filler (heuristic).
  var FILLER_WORDS = [
    'just', 'actually', 'basically', 'simply', 'really', 'very', 'quite',
    'maybe', 'perhaps', 'well', 'um', 'uh', 'uhh', 'hmm',
    'eh', 'ok', 'okay', 'thanks', 'btw', 'fyi'
  ];

  // Multi-word filler phrases (heuristic).
  var FILLER_PHRASES = [
    'i think', 'i feel', 'i guess', 'i believe', 'to be honest',
    'in my opinion', 'as an ai language model', 'as an ai', 'as a language model'
  ];

  function countWordOccurrences(text, word) {
    var re = new RegExp('\\b' + word + '\\b', 'gi');
    return (text.match(re) || []).length;
  }

  function countPhraseOccurrences(text, phrase) {
    var lower = text.toLowerCase();
    var count = 0;
    var idx = lower.indexOf(phrase.toLowerCase());
    while (idx !== -1) {
      count++;
      idx = lower.indexOf(phrase.toLowerCase(), idx + phrase.length);
    }
    return count;
  }

  // Split a text into sentences, keeping the trailing separator
  // (spaces, newlines, punctuation) as part of each sentence.
  function splitSentences(text) {
    var parts = [];
    if (!text) return parts;
    var re = /[.!?]+(?=\s|$)/g;
    var last = 0;
    var m;
    while ((m = re.exec(text)) !== null) {
      var end = re.lastIndex;
      parts.push(text.slice(last, end));
      last = end;
    }
    if (last < text.length) parts.push(text.slice(last));
    return parts;
  }

  function normalizeKey(s) {
    return s.toLowerCase().replace(/[^a-z0-9\u0900-\u097F]/g, '').replace(/\s+/g, ' ').trim();
  }

  function countMatches(re, text) {
    if (!text) return 0;
    var m = text.match(re);
    return m ? m.length : 0;
  }

  function analyzePrompt(text) {
    var result = {
      text: typeof text === 'string' ? text : '',
      wordCount: 0,
      charCount: typeof text === 'string' ? text.length : 0,
      sentenceCount: 0,
      lineCount: 0,
      codeBlocks: [],
      inlineCodeCount: 0,
      urls: [],
      numbers: [],
      quotedCount: 0,
      fillerWords: {},
      duplicateInstructions: [],
      longSentences: [],
      hasNepali: false,
      hasEnglish: false,
      language: 'unknown'
    };

    if (typeof text !== 'string' || text.length === 0) return result;

    // Words
    var words = [];
    var wordRe = /[\p{L}\p{N}]+/gu;
    var m;
    while ((m = wordRe.exec(text)) !== null) words.push(m[0]);
    result.wordCount = words.length;

    // Code blocks (``` fenced)
    var codeRe = /```[\s\S]*?```/g;
    while ((m = codeRe.exec(text)) !== null) result.codeBlocks.push(m[0]);

    // Inline code (`...`)
    var icRe = /`[^`\n]+`/g;
    while ((m = icRe.exec(text)) !== null) result.inlineCodeCount++;

    // URLs
    var urlRe = /https?:\/\/[^\s)]+/g;
    while ((m = urlRe.exec(text)) !== null) result.urls.push(m[0]);

    // Numbers
    var numRe = /\b\d+(?:\.\d+)?\b/g;
    while ((m = numRe.exec(text)) !== null) result.numbers.push(m[0]);

    // Quoted strings
    var quoteRe = /"[^"\n]*"|'[^'\n]*'/g;
    while ((m = quoteRe.exec(text)) !== null) result.quotedCount++;

    // Filler words / phrases
    for (var i = 0; i < FILLER_WORDS.length; i++) {
      var c = countWordOccurrences(text, FILLER_WORDS[i]);
      if (c > 0) result.fillerWords[FILLER_WORDS[i]] = c;
    }
    for (var j = 0; j < FILLER_PHRASES.length; j++) {
      var pc = countPhraseOccurrences(text, FILLER_PHRASES[j]);
      if (pc > 0) result.fillerWords[FILLER_PHRASES[j]] = pc;
    }

    // Sentences
    var sentences = splitSentences(text);
    result.sentenceCount = sentences.length;
    result.lineCount = text.split('\n').length;

    // Duplicate instructions (same normalized sentence repeated)
    var seen = {};
    var dupList = [];
    sentences.forEach(function (s) {
      var key = normalizeKey(s);
      if (seen[key]) {
        if (seen[key] === 1) dupList.push({ normalized: key, count: 2 });
        seen[key] = (seen[key] || 1) + 1;
      } else {
        seen[key] = 1;
      }
    });
    result.duplicateInstructions = dupList;

    // Long sentences (> 20 words)
    sentences.forEach(function (s, idx) {
      var wc = countMatches(/[\p{L}\p{N}]+/gu, s);
      if (wc > 20) result.longSentences.push({ index: idx, wordCount: wc });
    });

    // Language detection
    if (/\p{Script=Devanagari}/u.test(text)) result.hasNepali = true;
    if (/[A-Za-z]/.test(text)) result.hasEnglish = true;
    if (result.hasNepali && result.hasEnglish) result.language = 'mixed';
    else if (result.hasNepali) result.language = 'ne';
    else if (result.hasEnglish) result.language = 'en';
    else result.language = 'unknown';

    return result;
  }

  AI.PromptAnalyzer = {
    analyze: analyzePrompt
  };

})(typeof globalThis !== 'undefined' ? globalThis : window);
