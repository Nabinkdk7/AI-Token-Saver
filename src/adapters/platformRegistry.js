/**
 * platformRegistry.js
 * Shared, dependency-free metadata for all integrated AI platforms.
 * Loaded in content scripts, popup, settings, dashboard and service worker
 * (via importScripts) so URL -> platform mapping is consistent everywhere.
 *
 * Classic script - no modules. Attaches AI.Platforms.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});

  var LIST = [
    {
      id: 'chatgpt',
      name: 'ChatGPT',
      hosts: ['chatgpt.com'],
      urlPatterns: ['https://chatgpt.com/*'],
      tokenizer: 'chatgpt',
      integration: 'dedicated'
    },
    {
      id: 'claude',
      name: 'Claude',
      hosts: ['claude.ai'],
      urlPatterns: ['https://claude.ai/*'],
      tokenizer: 'claude',
      integration: 'dedicated'
    },
    {
      id: 'gemini',
      name: 'Google Gemini',
      hosts: ['gemini.google.com'],
      urlPatterns: ['https://gemini.google.com/*'],
      tokenizer: 'gemini',
      integration: 'dedicated'
    },
    {
      id: 'aistudio',
      name: 'Google AI Studio',
      hosts: ['aistudio.google.com'],
      urlPatterns: ['https://aistudio.google.com/*'],
      tokenizer: 'aistudio',
      integration: 'dedicated'
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      // Detect family hosts for labelling, but only chat.deepseek.com is
      // auto-injected (minimum required host permissions).
      hosts: ['deepseek.com'],
      urlPatterns: ['https://chat.deepseek.com/*'],
      tokenizer: 'deepseek',
      integration: 'dedicated'
    },
    {
      id: 'copilot',
      name: 'Microsoft Copilot',
      hosts: ['copilot.microsoft.com'],
      urlPatterns: ['https://copilot.microsoft.com/*'],
      tokenizer: 'copilot',
      integration: 'dedicated'
    },
    {
      id: 'perplexity',
      name: 'Perplexity',
      hosts: ['perplexity.ai'],
      urlPatterns: ['https://perplexity.ai/*', 'https://www.perplexity.ai/*'],
      tokenizer: 'perplexity',
      integration: 'dedicated'
    }
  ];

  var BY_ID = {};
  var MATCH_PATTERNS = [];
  LIST.forEach(function (p) {
    BY_ID[p.id] = p;
    p.urlPatterns.forEach(function (u) {
      if (MATCH_PATTERNS.indexOf(u) === -1) MATCH_PATTERNS.push(u);
    });
  });

  function stripHost(value) {
    if (typeof value !== 'string') return '';
    var s = value.trim().toLowerCase();
    if (!s) return '';
    if (s.indexOf('://') !== -1) {
      try {
        s = new URL(s).hostname.toLowerCase();
      } catch (e) {
        s = s.split('://')[1] || '';
        s = s.split('/')[0].split('?')[0].split('#')[0];
      }
    } else {
      s = s.split('/')[0].split('?')[0].split('#')[0];
      // Strip port if present
      if (s.charAt(0) !== '[' && s.indexOf(':') !== -1) s = s.split(':')[0];
    }
    if (s.charAt(s.length - 1) === '.') s = s.slice(0, -1);
    return s;
  }

  function hostMatches(hostOrUrl, suffix) {
    var h = stripHost(hostOrUrl);
    var s = stripHost(suffix);
    if (!h || !s) return false;
    return h === s || (h.length > s.length + 1 && h.slice(-(s.length + 1)) === '.' + s);
  }

  function hostOf(url) {
    return stripHost(url);
  }

  function matchesUrlPattern(url, pattern) {
    if (typeof url !== 'string' || typeof pattern !== 'string') return false;
    var pm = pattern.match(/^([a-z][a-z0-9+.-]*):\/\/([^/]+)(\/.*)?$/i);
    var um = url.match(/^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)(\/[^?#]*)?(\?[^#]*)?(#.*)?$/i);
    if (!pm || !um) return false;
    if (pm[1].toLowerCase() !== um[1].toLowerCase()) return false;
    var patHost = pm[2].toLowerCase();
    var urlHost = um[2].toLowerCase();
    var atIdx = urlHost.lastIndexOf('@');
    if (atIdx !== -1) urlHost = urlHost.slice(atIdx + 1);
    var colonIdx = urlHost.charAt(0) !== '[' ? urlHost.indexOf(':') : -1;
    if (colonIdx !== -1) urlHost = urlHost.slice(0, colonIdx);
    if (patHost.indexOf('*.') === 0) {
      var base = patHost.slice(2);
      if (urlHost !== base && !hostMatches(urlHost, base)) return false;
    } else if (patHost !== urlHost) {
      return false;
    }
    var patPath = pm[3] || '/';
    var urlPath = um[3] || '/';
    if (patPath.slice(-1) === '*') {
      return urlPath.indexOf(patPath.slice(0, -1)) === 0;
    }
    return urlPath === patPath;
  }

  function detectFromUrl(url) {
    if (typeof url !== 'string' || !url) return null;
    var host = stripHost(url);
    if (!host || host.indexOf('.') === -1) return null;
    var i, j, p;
    // Exact host entries win first.
    for (i = 0; i < LIST.length; i++) {
      p = LIST[i];
      for (j = 0; j < p.hosts.length; j++) {
        if (host === p.hosts[j]) return p;
      }
    }
    // Then subdomain suffix matches.
    for (i = 0; i < LIST.length; i++) {
      p = LIST[i];
      for (j = 0; j < p.hosts.length; j++) {
        if (hostMatches(host, p.hosts[j])) return p;
      }
    }
    return null;
  }

  function isInjectableUrl(url) {
    for (var i = 0; i < MATCH_PATTERNS.length; i++) {
      if (matchesUrlPattern(url, MATCH_PATTERNS[i])) return true;
    }
    return false;
  }

  function getLabel(id) {
    if (id === 'compare') return 'Comparison page';
    if (BY_ID[id]) return BY_ID[id].name;
    return id || 'Unknown';
  }

  function getTokenizerProvider(id) {
    return BY_ID[id] ? BY_ID[id].tokenizer : (id || 'base');
  }

  AI.Platforms = {
    list: LIST,
    byId: BY_ID,
    hostMatches: hostMatches,
    hostOf: hostOf,
    stripHost: stripHost,
    matchesUrlPattern: matchesUrlPattern,
    detectFromUrl: detectFromUrl,
    isInjectableUrl: isInjectableUrl,
    getLabel: getLabel,
    getTokenizerProvider: getTokenizerProvider,
    getMatchPatterns: function () {
      return MATCH_PATTERNS.slice();
    }
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
