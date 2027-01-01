/**
 * background.js
 * MV3 service worker for AI Token Saver.
 *
 * Responsibilities:
 *  - Seed default settings on install (preserving user settings and events).
 *  - Own the toolbar action icon, badge text and tooltip per tab using
 *    chrome.action.setIcon / setBadgeText / setBadgeBackgroundColor / setTitle.
 *  - Reflect ACTUAL extension state:
 *      active      -> blue/green ON icon, green "ON" badge (enabled + editor ready)
 *      disabled    -> grey icon, grey "OFF" badge (master switch OFF)
 *      error/warn  -> warning icon, red/amber "!" badge (integration error or editor missing)
 *      unsupported -> neutral icon, no badge (idle; never claims ON)
 *  - Recompute icon state on tab activation, navigation, startup and settings
 *    changes. No background polling loops.
 *  - Check GitHub Releases for extension updates (official configured repo only),
 *    notify users, and expose a safe update workflow (no silent self-install).
 *
 * Prompt text NEVER passes through this worker (status reports carry only
 * booleans, platform ids, editor types and token estimates are not sent here).
 * Classic script - no modules.
 */
(function () {
  'use strict';

  // Load shared classic scripts into the worker scope.
  try {
    if (typeof importScripts === 'function') {
      var regUrl = (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function')
        ? chrome.runtime.getURL('src/adapters/platformRegistry.js')
        : '../adapters/platformRegistry.js';
      try { importScripts(regUrl); }
      catch (eFirst) { importScripts('../adapters/platformRegistry.js'); }
      var updUrl = (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function')
        ? chrome.runtime.getURL('src/core/updateManager.js')
        : '../core/updateManager.js';
      try { importScripts(updUrl); }
      catch (eUpd) { importScripts('../core/updateManager.js'); }
    }
  } catch (eImport) { /* fallback detector below still works */ }

  var DEFAULT_SETTINGS = {
    mode: 'auto',
    autoDebounceMs: 600,
    autoSuggest: true,
    showComparison: true,
    storePrompts: false,
    compressLogs: false,
    theme: 'dark',
    enabled: true
  };

  var SETTINGS_KEY = 'ats.settings';
  var EVENTS_KEY = 'ats.events';
  var UPDATE_KEY = 'ats.update';
  var UPDATE_ALARM = 'ats-update-check';

  // Fallback table used only if platformRegistry.js could not be imported.
  var FALLBACK_PLATFORMS = [
    { id: 'chatgpt', name: 'ChatGPT', pattern: 'https://chatgpt.com/*', hostSuffix: 'chatgpt.com' },
    { id: 'claude', name: 'Claude', pattern: 'https://claude.ai/*', hostSuffix: 'claude.ai' },
    { id: 'gemini', name: 'Google Gemini', pattern: 'https://gemini.google.com/*', hostSuffix: 'gemini.google.com' },
    { id: 'aistudio', name: 'Google AI Studio', pattern: 'https://aistudio.google.com/*', hostSuffix: 'aistudio.google.com' },
    { id: 'deepseek', name: 'DeepSeek', pattern: 'https://chat.deepseek.com/*', hostSuffix: 'deepseek.com' },
    { id: 'copilot', name: 'Microsoft Copilot', pattern: 'https://copilot.microsoft.com/*', hostSuffix: 'copilot.microsoft.com' },
    { id: 'perplexity', name: 'Perplexity', pattern: 'https://perplexity.ai/*', hostSuffix: 'perplexity.ai' },
    { id: 'perplexity', name: 'Perplexity', pattern: 'https://www.perplexity.ai/*', hostSuffix: 'perplexity.ai' }
  ];

  var ICON_SETS = {
    active: { 16: 'icons/active/icon16.png', 48: 'icons/active/icon48.png', 128: 'icons/active/icon128.png' },
    disabled: { 16: 'icons/disabled/icon16.png', 48: 'icons/disabled/icon48.png', 128: 'icons/disabled/icon128.png' },
    error: { 16: 'icons/error/icon16.png', 48: 'icons/error/icon48.png', 128: 'icons/error/icon128.png' },
    unsupported: { 16: 'icons/unsupported/icon16.png', 48: 'icons/unsupported/icon48.png', 128: 'icons/unsupported/icon128.png' }
  };

  var settingsCache = mergeSettings({});
  var settingsLoaded = false;
  var settingsWaiters = [];
  var tabStates = {};       // tabId -> last visual/status summary
  var tabSeq = {};          // tabId -> monotonically increasing request sequence
  var retryTimers = {};     // tabId -> timeout handle

  // Update system (GitHub Releases, official repo only).
  var updateStateCache = null;
  var updateCheckInFlight = null;

  function mergeSettings(obj) {
    var out = {};
    for (var k in DEFAULT_SETTINGS) out[k] = DEFAULT_SETTINGS[k];
    if (obj && typeof obj === 'object') {
      for (var k2 in obj) {
        if (Object.prototype.hasOwnProperty.call(obj, k2) && k2 !== '__proto__' && k2 !== 'constructor' && k2 !== 'prototype') {
          out[k2] = obj[k2];
        }
      }
    }
    return out;
  }

  function storageArea() {
    return (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) ? chrome.storage.local : null;
  }

  function consumeLastError() {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime) return chrome.runtime.lastError || null;
    } catch (e) { /* ignore */ }
    return null;
  }

  function ensureSettingsLoaded(cb) {
    if (settingsLoaded) { cb(settingsCache); return; }
    settingsWaiters.push(cb);
    if (settingsWaiters.length > 1) return;
    var area = storageArea();
    if (!area || typeof area.get !== 'function') {
      settingsLoaded = true;
      flushWaiters();
      return;
    }
    area.get([SETTINGS_KEY], function (res) {
      settingsCache = mergeSettings(res && res[SETTINGS_KEY]);
      settingsLoaded = true;
      flushWaiters();
    });
  }

  function flushWaiters() {
    var list = settingsWaiters.slice();
    settingsWaiters = [];
    list.forEach(function (fn) {
      try { fn(settingsCache); } catch (e) { /* ignore */ }
    });
  }

  // ---------------- update system (GitHub Releases) ----------------
  function getUpdateManager() {
    var root = typeof globalThis !== 'undefined' ? globalThis : self;
    return root.AI && root.AI.UpdateManager ? root.AI.UpdateManager : null;
  }

  function getUpdateConfig() {
    var U = getUpdateManager();
    var base = U ? U.getConfig() : {
      GITHUB_OWNER: 'Nabinkdk7',
      GITHUB_REPO: 'AI-Token-Saver',
      ASSET_NAME: 'AI-Token-Saver.zip',
      CHECKSUM_ASSET_NAME: 'AI-Token-Saver.zip.sha256',
      MIN_CHECK_INTERVAL_MS: 30 * 60 * 1000,
      ALARM_PERIOD_MINUTES: 360
    };
    // Repo name is fixed for this project distribution; owner remains configurable.
    base.GITHUB_REPO = 'AI-Token-Saver';
    base.ASSET_NAME = 'AI-Token-Saver.zip';
    base.CHECKSUM_ASSET_NAME = 'AI-Token-Saver.zip.sha256';
    return base;
  }

  function getInstalledVersion() {
    var U = getUpdateManager();
    if (U && typeof U.getInstalledVersion === 'function') return U.getInstalledVersion();
    try {
      if (chrome && chrome.runtime && chrome.runtime.getManifest) return chrome.runtime.getManifest().version || '0.0.0';
    } catch (e) { /* ignore */ }
    return '0.0.0';
  }

  function defaultUpdateState() {
    var U = getUpdateManager();
    if (U && typeof U.defaultUpdateState === 'function') return U.defaultUpdateState(getInstalledVersion());
    return {
      installedVersion: getInstalledVersion(),
      latestVersion: null,
      latestTag: null,
      latestReleaseUrl: null,
      latestAssetName: null,
      latestAssetUrl: null,
      latestChecksumUrl: null,
      latestChecksum: null,
      releaseNotes: '',
      publishedAt: null,
      status: 'unknown',
      lastCheckedAt: null,
      lastSuccessfulCheckAt: null,
      lastNotifiedVersion: null,
      lastError: null,
      downloadVerifiedVersion: null,
      downloadFileId: null,
      lastDownloadAt: null
    };
  }

  function normalizeUpdateState(raw) {
    var U = getUpdateManager();
    var base = defaultUpdateState();
    if (U && typeof U.mergeUpdateState === 'function') {
      var merged = U.mergeUpdateState(base, raw || {});
      merged.installedVersion = getInstalledVersion();
      return merged;
    }
    var out = base;
    if (raw && typeof raw === 'object') {
      for (var k in raw) {
        if (Object.prototype.hasOwnProperty.call(raw, k)) out[k] = raw[k];
      }
    }
    out.installedVersion = getInstalledVersion();
    return out;
  }

  function loadUpdateState(cb) {
    if (updateStateCache) { cb(updateStateCache); return; }
    var area = storageArea();
    if (!area || typeof area.get !== 'function') {
      updateStateCache = defaultUpdateState();
      cb(updateStateCache);
      return;
    }
    area.get([UPDATE_KEY], function (res) {
      updateStateCache = normalizeUpdateState(res && res[UPDATE_KEY]);
      cb(updateStateCache);
    });
  }

  function saveUpdateState(patch, cb) {
    loadUpdateState(function (current) {
      var next = normalizeUpdateState(Object.assign({}, current, patch || {}));
      updateStateCache = next;
      var area = storageArea();
      if (!area || typeof area.set !== 'function') { if (cb) cb(next); return; }
      var payload = {};
      payload[UPDATE_KEY] = next;
      area.set(payload, function () { if (cb) cb(next); });
    });
  }

  function getPublicUpdateState() {
    var s = normalizeUpdateState(updateStateCache || defaultUpdateState());
    return {
      installedVersion: s.installedVersion,
      latestVersion: s.latestVersion,
      latestTag: s.latestTag,
      latestReleaseUrl: s.latestReleaseUrl,
      latestAssetName: s.latestAssetName,
      latestAssetUrl: s.latestAssetUrl,
      latestChecksum: s.latestChecksum || null,
      releaseNotes: s.releaseNotes || '',
      publishedAt: s.publishedAt || null,
      status: s.status || 'unknown',
      lastCheckedAt: s.lastCheckedAt || null,
      lastSuccessfulCheckAt: s.lastSuccessfulCheckAt || null,
      lastNotifiedVersion: s.lastNotifiedVersion || null,
      lastError: s.lastError || null,
      downloadVerifiedVersion: s.downloadVerifiedVersion || null,
      lastDownloadAt: s.lastDownloadAt || null,
      updateAvailable: !!(s.latestVersion && isNewerVersionSafe(s.latestVersion, s.installedVersion)),
      config: getUpdateConfig()
    };
  }

  function isNewerVersionSafe(latest, installed) {
    var U = getUpdateManager();
    if (U && typeof U.isNewerVersion === 'function') return U.isNewerVersion(latest, installed);
    return false;
  }

  function canUseNotifications() {
    return typeof chrome !== 'undefined' && !!chrome.notifications && typeof chrome.notifications.create === 'function';
  }

  function canUseAlarms() {
    return typeof chrome !== 'undefined' && !!chrome.alarms && typeof chrome.alarms.create === 'function';
  }

  function showUpdateNotification(state) {
    if (!canUseNotifications()) return;
    if (!state || !state.updateAvailable || !state.latestVersion) return;
    var title = 'AI Token Saver Update Available';
    var message = 'A new version is available. Update AI Token Saver to get the latest improvements.';
    var options = {
      type: 'basic',
      iconUrl: (chrome.runtime && chrome.runtime.getURL) ? chrome.runtime.getURL('icons/icon128.png') : 'icons/icon128.png',
      title: title,
      message: message,
      priority: 1
    };
    try {
      chrome.notifications.create('ats-update-' + state.latestVersion, options, function () { consumeLastError(); });
    } catch (e) { /* ignore */ }
  }

  function maybeNotifyUpdate(state, cb) {
    state = normalizeUpdateState(state);
    var updateAvailable = !!(state.latestVersion && isNewerVersionSafe(state.latestVersion, state.installedVersion));
    if (!updateAvailable) {
      // If installed is now same or newer, clear last notified marker for that old version.
      if (cb) cb(state, false);
      return;
    }
    if (state.lastNotifiedVersion === state.latestVersion) {
      if (cb) cb(state, false);
      return;
    }
    showUpdateNotification({ updateAvailable: true, latestVersion: state.latestVersion });
    saveUpdateState({ lastNotifiedVersion: state.latestVersion }, function (next) {
      if (cb) cb(next, true);
    });
  }

  function refreshBadgeAfterUpdateChange() {
    try { applyGlobalDefault(); } catch (e) { /* ignore */ }
    refreshAllTabs({ allowRetry: false });
  }

  function scheduleUpdateAlarm() {
    if (!canUseAlarms()) return;
    try {
      var cfg = getUpdateConfig();
      chrome.alarms.create(UPDATE_ALARM, { periodInMinutes: cfg.ALARM_PERIOD_MINUTES || 360 });
    } catch (e) { /* ignore */ }
  }

  function withUpdateStatus(status, extra, cb) {
    var patch = Object.assign({ status: status, lastError: null }, extra || {});
    saveUpdateState(patch, function (s) { if (cb) cb(s); });
  }

  function checkForUpdates(opts, cb) {
    opts = opts || {};
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    cb = typeof cb === 'function' ? cb : function () {};
    var force = !!opts.force;
    var source = opts.source || 'unknown';

    loadUpdateState(function (current) {
      current = normalizeUpdateState(current);
      var U = getUpdateManager();
      var cfg = getUpdateConfig();
      var minInterval = cfg.MIN_CHECK_INTERVAL_MS || 30 * 60 * 1000;
      var recentlyChecked = current.lastCheckedAt && (Date.now() - current.lastCheckedAt) < minInterval;

      if (!force && recentlyChecked && current.status !== 'Checking') {
        cb({ ok: true, skipped: true, reason: 'recently-checked', state: getPublicUpdateState() });
        return;
      }
      if (updateCheckInFlight) {
        cb({ ok: true, skipped: true, reason: 'check-in-flight', state: getPublicUpdateState() });
        return;
      }

      var checkingPatch = { status: (U && U.STATUS ? U.STATUS.CHECKING : 'Checking'), lastCheckedAt: Date.now(), lastError: null };
      saveUpdateState(checkingPatch, function () {
        refreshBadgeAfterUpdateChange();
        if (!U || typeof U.checkForUpdates !== 'function') {
          saveUpdateState({ status: 'Error', lastError: 'Update manager is unavailable.', lastCheckedAt: Date.now() }, function (s) {
            refreshBadgeAfterUpdateChange();
            cb({ ok: false, error: 'Update manager is unavailable.', state: getPublicUpdateState() });
          });
          return;
        }

        updateCheckInFlight = U.checkForUpdates({ config: cfg, installedVersion: getInstalledVersion() })
          .then(function (result) {
            updateCheckInFlight = null;
            if (!result || !result.ok) {
              var errStatus = (result && result.status) || 'Error';
              var errMsg = (result && result.error) || 'Update check failed.';
              return saveUpdateState({
                status: errStatus,
                lastError: errMsg,
                lastCheckedAt: (result && result.checkedAt) || Date.now()
              }, function (s) {
                refreshBadgeAfterUpdateChange();
                cb({ ok: false, status: errStatus, error: errMsg, source: source, state: getPublicUpdateState() });
              });
            }

            var nextPatch = {
              installedVersion: getInstalledVersion(),
              latestVersion: result.latestVersion,
              latestTag: result.latestTag,
              latestReleaseUrl: result.releaseUrl,
              latestAssetName: result.assetName,
              latestAssetUrl: result.assetUrl,
              latestChecksumUrl: result.checksumAssetUrl || null,
              latestChecksum: result.checksum || null,
              releaseNotes: result.releaseNotes || '',
              publishedAt: result.publishedAt || null,
              status: result.status,
              lastCheckedAt: result.checkedAt || Date.now(),
              lastSuccessfulCheckAt: result.checkedAt || Date.now(),
              lastError: null
            };

            // If version changed and no longer newer than installed, do not keep stale "update available".
            var updateAvailable = !!result.updateAvailable;
            if (!updateAvailable) {
              nextPatch.downloadVerifiedVersion = null;
              nextPatch.downloadFileId = null;
            }

            saveUpdateState(nextPatch, function (saved) {
              maybeNotifyUpdate(saved, function () {
                refreshBadgeAfterUpdateChange();
                cb({ ok: true, status: saved.status, updateAvailable: updateAvailable, source: source, state: getPublicUpdateState() });
              });
            });
          })
          .catch(function (err) {
            updateCheckInFlight = null;
            var msg = String(err && err.message || err || 'Update check failed.');
            var offline = /failed to fetch|network|offline/i.test(msg);
            saveUpdateState({
              status: offline ? 'Offline' : 'Error',
              lastError: offline ? 'No internet connection. Update check could not reach GitHub.' : msg,
              lastCheckedAt: Date.now()
            }, function () {
              refreshBadgeAfterUpdateChange();
              cb({ ok: false, status: offline ? 'Offline' : 'Error', error: msg, source: source, state: getPublicUpdateState() });
            });
          });
      });
    });
  }

  function openOfficialReleasePage(cb) {
    loadUpdateState(function (s) {
      var url = s && s.latestReleaseUrl;
      var cfg = getUpdateConfig();
      var U = getUpdateManager();
      if (!url && U && typeof U.getLatestReleasePageUrl === 'function') url = U.getLatestReleasePageUrl(cfg);
      if (!url) url = 'https://github.com/' + encodeURIComponent(cfg.GITHUB_OWNER) + '/' + encodeURIComponent(cfg.GITHUB_REPO) + '/releases/latest';
      try {
        if (chrome.tabs && chrome.tabs.create) {
          chrome.tabs.create({ url: url }, function () { consumeLastError(); if (cb) cb({ ok: true, url: url }); });
        } else {
          if (cb) cb({ ok: false, error: 'tabs API unavailable', url: url });
        }
      } catch (e) {
        if (cb) cb({ ok: false, error: String(e && e.message || e), url: url });
      }
    });
  }

  function requestBrowserUpdateCheck(cb) {
    cb = typeof cb === 'function' ? cb : function () {};
    try {
      if (!chrome.runtime || typeof chrome.runtime.requestUpdateCheck !== 'function') {
        cb({ ok: false, supported: false, status: 'unsupported', message: 'Browser update check API is not available. For unpacked installs, download the latest ZIP and reload the extension manually.' });
        return;
      }
      chrome.runtime.requestUpdateCheck(function (status, details) {
        consumeLastError();
        // status: 'update_available' | 'no_update' | 'throttled'
        cb({ ok: true, supported: true, status: status || 'unknown', details: details || null });
      });
    } catch (e) {
      cb({ ok: false, supported: false, status: 'error', message: String(e && e.message || e) });
    }
  }

  function updateBadgeTextForVisual(visual) {
    var baseBadge = visual && visual.badge ? String(visual.badge) : '';
    var baseColor = visual && visual.badgeColor ? visual.badgeColor : '#64748b';
    var baseTitle = visual && visual.title ? String(visual.title) : 'AI Token Saver';
    var s = updateStateCache;
    var updateAvailable = !!(s && s.latestVersion && isNewerVersionSafe(s.latestVersion, s.installedVersion));
    if (!updateAvailable) return { badge: baseBadge, badgeColor: baseColor, title: baseTitle };
    var suffix = ' | Update available: v' + s.latestVersion + ' (open popup)';
    // Preserve critical tab-state badges (ON/OFF/!) and only add UPD where badge is empty.
    if (!baseBadge) {
      return { badge: 'UPD', badgeColor: '#2563eb', title: baseTitle + suffix };
    }
    return { badge: baseBadge, badgeColor: baseColor, title: baseTitle + suffix };
  }

  // ---------------- URL / platform helpers ----------------
  function getPlatformsApi() {
    var root = typeof globalThis !== 'undefined' ? globalThis : self;
    return root.AI && root.AI.Platforms ? root.AI.Platforms : null;
  }

  function fallbackHostOf(url) {
    if (typeof url !== 'string') return '';
    try {
      if (typeof URL === 'function') return new URL(url).hostname.toLowerCase();
    } catch (e) { /* fall through to regex */ }
    var m = url.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i);
    if (!m) return '';
    var h = m[1].toLowerCase();
    var at = h.lastIndexOf('@');
    if (at !== -1) h = h.slice(at + 1);
    if (h.charAt(0) !== '[' && h.indexOf(':') !== -1) h = h.split(':')[0];
    return h.replace(/\.$/, '');
  }

  function fallbackHostMatches(host, suffix) {
    return host === suffix || (host.length > suffix.length + 1 && host.slice(-(suffix.length + 1)) === '.' + suffix);
  }

  function fallbackMatchesPattern(url, pattern) {
    if (typeof url !== 'string' || typeof pattern !== 'string') return false;
    var m = pattern.match(/^https:\/\/([^/]+)\/\*$/);
    if (!m || url.indexOf('https://') !== 0) return false;
    var rest = url.slice(8);
    var slash = rest.indexOf('/');
    var hostPart = (slash === -1 ? rest : rest.slice(0, slash)).toLowerCase();
    if (m[1].indexOf('*.') === 0) return fallbackHostMatches(hostPart, m[1].slice(2));
    return hostPart === m[1].toLowerCase();
  }

  function detectPlatformEntry(url) {
    var P = getPlatformsApi();
    if (P) return P.detectFromUrl(url);
    var host = fallbackHostOf(url);
    if (!host) return null;
    for (var i = 0; i < FALLBACK_PLATFORMS.length; i++) {
      if (fallbackHostMatches(host, FALLBACK_PLATFORMS[i].hostSuffix)) {
        return { id: FALLBACK_PLATFORMS[i].id, name: FALLBACK_PLATFORMS[i].name };
      }
    }
    return null;
  }

  function isInjectableUrl(url) {
    var P = getPlatformsApi();
    if (P) return P.isInjectableUrl(url);
    for (var i = 0; i < FALLBACK_PLATFORMS.length; i++) {
      if (fallbackMatchesPattern(url, FALLBACK_PLATFORMS[i].pattern)) return true;
    }
    return false;
  }

  // ---------------- chrome.action helpers ----------------
  function callAction(method, args) {
    try {
      if (typeof chrome === 'undefined' || !chrome.action || typeof chrome.action[method] !== 'function') return;
      var ret = chrome.action[method](args, function () { consumeLastError(); });
      if (ret && typeof ret.then === 'function') ret.then(null, function () {});
    } catch (e) { /* tab may be closing */ }
  }

  function applyVisual(tabId, visual) {
    if (tabId === undefined || tabId === null) return;
    tabStates[tabId] = visual;
    var overlaid = updateBadgeTextForVisual(visual);
    var iconArgs = { tabId: tabId, path: ICON_SETS[visual.iconState] || ICON_SETS.unsupported };
    var badgeArgs = { tabId: tabId, text: overlaid.badge || '' };
    var colorArgs = { tabId: tabId, color: overlaid.badgeColor || '#64748b' };
    var titleArgs = { tabId: tabId, title: overlaid.title || 'AI Token Saver' };
    callAction('setIcon', iconArgs);
    callAction('setBadgeText', badgeArgs);
    callAction('setBadgeBackgroundColor', colorArgs);
    callAction('setTitle', titleArgs);
  }

  function applyGlobalDefault() {
    var base = { badge: '', badgeColor: '#64748b', title: 'AI Token Saver - Idle' };
    var overlaid = updateBadgeTextForVisual(base);
    var iconArgs = { path: ICON_SETS.unsupported };
    var badgeArgs = { text: overlaid.badge || '' };
    var colorArgs = { color: overlaid.badgeColor || '#64748b' };
    var titleArgs = { title: overlaid.title || 'AI Token Saver - Idle' };
    try {
      if (chrome.action && chrome.action.setIcon) chrome.action.setIcon(iconArgs);
      if (chrome.action && chrome.action.setBadgeText) chrome.action.setBadgeText(badgeArgs);
      if (chrome.action && chrome.action.setBadgeBackgroundColor) chrome.action.setBadgeBackgroundColor(colorArgs);
      if (chrome.action && chrome.action.setTitle) chrome.action.setTitle(titleArgs);
    } catch (e) { /* ignore */ }
  }

  // ---------------- visual state mapping ----------------
  function visualForInput(input) {
    // input: { enabled, url, starting, reachable, csStatus, platformEntry, injectable }
    var pEntry = input.platformEntry || detectPlatformEntry(input.url || '');
    var pName = pEntry ? pEntry.name : 'AI site';
    var pId = pEntry ? pEntry.id : null;

    if (!input.enabled) {
      return {
        iconState: 'disabled', badge: 'OFF', badgeColor: '#6b7280', state: 'disabled',
        platform: pId, platformName: pEntry ? pEntry.name : null, inputFound: false,
        integrationStatus: 'disabled', contentScriptAlive: false,
        title: 'AI Token Saver - OFF (extension disabled)'
      };
    }

    if (!input.injectable) {
      return {
        iconState: 'unsupported', badge: '', badgeColor: '#64748b', state: 'unsupported',
        platform: pId, platformName: pEntry ? pEntry.name : null, inputFound: false,
        integrationStatus: pEntry ? 'platform-url-not-auto-injected' : 'unsupported-website', contentScriptAlive: false,
        title: pEntry
          ? 'AI Token Saver - Idle on this URL (' + pName + ' auto-injection limited to chat URLs; manual fallback in popup)'
          : 'AI Token Saver - Idle (not an integrated AI website)'
      };
    }

    if (input.starting) {
      return {
        iconState: 'unsupported', badge: '', badgeColor: '#64748b', state: 'starting',
        platform: pId, platformName: pName, inputFound: false,
        integrationStatus: 'starting', contentScriptAlive: false,
        title: 'AI Token Saver - Starting on ' + pName + '...'
      };
    }

    if (!input.reachable) {
      return {
        iconState: 'error', badge: '!', badgeColor: '#dc2626', state: 'error',
        platform: pId, platformName: pName, inputFound: false,
        integrationStatus: 'content-script-unreachable', contentScriptAlive: false,
        reason: 'Content script is not responding on this page. Reload the tab or reload the extension.',
        title: 'AI Token Saver - ERROR on ' + pName + ': content script not responding (reload tab)'
      };
    }

    var cs = input.csStatus || {};
    var mode = cs.mode || settingsCache.mode || 'auto';
    var autoEffective = !!(cs.autoActive !== undefined ? cs.autoActive : (settingsCache.autoSuggest !== false && (mode === 'auto' || mode === 'both')));

    if (cs.state === 'disabled') {
      return {
        iconState: 'disabled', badge: 'OFF', badgeColor: '#6b7280', state: 'disabled',
        platform: pId, platformName: pName, inputFound: false,
        integrationStatus: 'disabled', contentScriptAlive: true, mode: mode, autoActive: false,
        title: 'AI Token Saver - OFF (disabled)'
      };
    }

    if (cs.state === 'error' || cs.lastError) {
      return {
        iconState: 'error', badge: '!', badgeColor: '#dc2626', state: 'error',
        platform: pId, platformName: cs.platformName || pName, inputFound: !!cs.inputFound,
        integrationStatus: 'integration-error', contentScriptAlive: true,
        editorType: cs.editorType || 'none', confidence: cs.confidence || 'none',
        reason: cs.reason || 'Adapter reported an integration error.', mode: mode, autoActive: autoEffective,
        autoDebounceMs: cs.autoDebounceMs || settingsCache.autoDebounceMs,
        title: 'AI Token Saver - ERROR on ' + (cs.platformName || pName) + ' (integration issue)'
      };
    }

    if (cs.state === 'active' && cs.inputFound) {
      var isFallback = !!(cs.fallbackUsed || cs.integrationStatus === 'fallback-generic');
      return {
        iconState: 'active', badge: 'ON', badgeColor: '#16a34a', state: 'active',
        platform: pId, platformName: cs.platformName || pName, inputFound: true,
        integrationStatus: isFallback ? 'fallback-generic' : 'ready',
        fallbackUsed: isFallback, contentScriptAlive: true,
        editorType: cs.editorType || 'unknown', confidence: cs.confidence || 'medium',
        mode: mode, autoSuggest: cs.autoSuggest !== false, autoActive: autoEffective,
        autoDebounceMs: cs.autoDebounceMs || settingsCache.autoDebounceMs,
        title: isFallback
          ? 'AI Token Saver - ON / ACTIVE on ' + (cs.platformName || pName) + ' via generic editor fallback (ready; prompts never change without approval)'
          : 'AI Token Saver - ON / ACTIVE on ' + (cs.platformName || pName) + ' (ready; prompts never change without approval)'
      };
    }

    // Enabled + running content script, but prompt editor not found yet.
    return {
      iconState: 'error', badge: '!', badgeColor: '#d97706', state: 'warning',
      platform: pId, platformName: cs.platformName || pName, inputFound: false,
      integrationStatus: 'editor-not-found', contentScriptAlive: true,
      editorType: 'none', confidence: 'none',
      reason: 'Prompt input box not detected on this page yet. Open a chat view or use manual copy-and-optimize in the popup.',
      mode: mode, autoSuggest: cs.autoSuggest !== false, autoActive: autoEffective,
      autoDebounceMs: cs.autoDebounceMs || settingsCache.autoDebounceMs,
      title: 'AI Token Saver - Ready, but prompt editor not found on ' + (cs.platformName || pName) + ' yet'
    };
  }

  // ---------------- content-script status query ----------------
  function sendTabStatusQuery(tabId, cb) {
    if (typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.sendMessage !== 'function') {
      cb(null, true);
      return;
    }
    var done = false;
    function finish(resp, err) {
      if (done) return;
      done = true;
      cb(resp || null, !!err || !resp);
    }
    try {
      var ret = chrome.tabs.sendMessage(tabId, { type: 'ats.getStatus' }, function (resp) {
        var err = consumeLastError();
        finish(resp, err);
      });
      if (ret && typeof ret.then === 'function') {
        ret.then(function (resp) { finish(resp, false); }, function () { finish(null, true); });
      } else if (ret !== undefined && chrome.tabs.sendMessage.length < 3) {
        finish(ret, false);
      }
    } catch (e) {
      finish(null, true);
    }
  }

  function clearRetry(tabId) {
    if (retryTimers[tabId]) { clearTimeout(retryTimers[tabId]); delete retryTimers[tabId]; }
  }

  function nextSeq(tabId) {
    tabSeq[tabId] = (tabSeq[tabId] || 0) + 1;
    return tabSeq[tabId];
  }

  function getTabUrl(tabId, hintUrl, cb) {
    if (typeof hintUrl === 'string' && hintUrl) { cb(hintUrl); return; }
    if (tabStates[tabId] && tabStates[tabId].url) { cb(tabStates[tabId].url); return; }
    try {
      if (chrome.tabs && typeof chrome.tabs.get === 'function') {
        chrome.tabs.get(tabId, function (tab) {
          consumeLastError();
          cb(tab && tab.url ? tab.url : '');
        });
        return;
      }
    } catch (e) { /* ignore */ }
    cb('');
  }

  function refreshTabStatus(tabId, opts, cb) {
    opts = opts || {};
    cb = typeof cb === 'function' ? cb : function () {};
    if (tabId === undefined || tabId === null) { cb({ ok: false, error: 'no-tab' }); return; }
    ensureSettingsLoaded(function (settings) {
      clearRetry(tabId);
      var seq = nextSeq(tabId);
      getTabUrl(tabId, opts.url, function (url) {
        if (seq !== tabSeq[tabId]) return;
        var pEntry = detectPlatformEntry(url);
        var injectable = isInjectableUrl(url);

        var applyAndFinish = function (visual, extra) {
          visual.url = url;
          visual.enabled = settings.enabled !== false;
          if (extra) { for (var k in extra) visual[k] = extra[k]; }
          applyVisual(tabId, visual);
          cb(Object.assign({ ok: true, tabId: tabId, url: url }, visual));
        };

        if (settings.enabled === false) {
          applyAndFinish(visualForInput({ enabled: false, url: url, injectable: injectable, platformEntry: pEntry }));
          return;
        }

        if (!injectable) {
          applyAndFinish(visualForInput({ enabled: true, url: url, injectable: false, platformEntry: pEntry }));
          return;
        }

        if (opts.immediateStart) {
          applyVisual(tabId, Object.assign(visualForInput({ enabled: true, url: url, starting: true, platformEntry: pEntry }), { url: url }));
        }

        sendTabStatusQuery(tabId, function (resp, failed) {
          if (seq !== tabSeq[tabId]) return;
          if (!failed && resp) {
            var visual = visualForInput({
              enabled: settings.enabled !== false,
              url: url,
              injectable: true,
              reachable: true,
              csStatus: resp,
              platformEntry: pEntry
            });
            applyAndFinish(visual);
            return;
          }

          // One bounded retry while the document_idle content script finishes loading.
          if (opts.allowRetry !== false && !opts.retried && typeof setTimeout === 'function') {
            applyVisual(tabId, Object.assign(visualForInput({ enabled: true, url: url, starting: true, platformEntry: pEntry }), { url: url }));
            retryTimers[tabId] = setTimeout(function () {
              delete retryTimers[tabId];
              refreshTabStatus(tabId, { url: url, allowRetry: true, retried: true }, cb);
            }, 350);
            // Immediate callback for popup so UI is responsive with "starting" state;
            // a later retry completion updates icon and storage of tabStates.
            cb(Object.assign({ ok: true, tabId: tabId, url: url, pendingRetry: true },
              visualForInput({ enabled: true, url: url, starting: true, platformEntry: pEntry })));
            return;
          }

          applyAndFinish(visualForInput({
            enabled: settings.enabled !== false,
            url: url,
            injectable: true,
            reachable: false,
            platformEntry: pEntry
          }));
        });
      });
    });
  }

  function refreshAllTabs(opts) {
    try {
      if (!chrome.tabs || typeof chrome.tabs.query !== 'function') return;
      chrome.tabs.query({}, function (tabs) {
        if (!tabs || !tabs.length) return;
        for (var i = 0; i < tabs.length; i++) {
          if (tabs[i] && typeof tabs[i].id === 'number') {
            refreshTabStatus(tabs[i].id, { url: tabs[i].url || '', allowRetry: !!(opts && opts.allowRetry), retried: !(opts && opts.allowRetry) }, function () {});
          }
        }
      });
    } catch (e) { /* ignore */ }
  }

  // ---------------- Install / startup / storage sync ----------------
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onInstalled) {
    chrome.runtime.onInstalled.addListener(function () {
      var area = storageArea();
      if (area) {
        area.get([SETTINGS_KEY, EVENTS_KEY, UPDATE_KEY], function (res) {
          var merged = mergeSettings(res && res[SETTINGS_KEY]);
          var payload = {};
          payload[SETTINGS_KEY] = merged;
          if (!res || !Array.isArray(res[EVENTS_KEY])) payload[EVENTS_KEY] = [];
          if (!res || !res[UPDATE_KEY] || typeof res[UPDATE_KEY] !== 'object') {
            payload[UPDATE_KEY] = defaultUpdateState();
          } else {
            payload[UPDATE_KEY] = normalizeUpdateState(res[UPDATE_KEY]);
          }
          area.set(payload, function () {
            settingsCache = merged;
            settingsLoaded = true;
            updateStateCache = normalizeUpdateState(payload[UPDATE_KEY]);
            flushWaiters();
            refreshAllTabs({ allowRetry: false });
            scheduleUpdateAlarm();
            checkForUpdates({ source: 'install', force: false }, function () {});
          });
        });
      } else {
        scheduleUpdateAlarm();
      }
    });
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onStartup) {
    chrome.runtime.onStartup.addListener(function () {
      settingsLoaded = false;
      updateStateCache = null;
      ensureSettingsLoaded(function () { refreshAllTabs({ allowRetry: true }); });
      scheduleUpdateAlarm();
      checkForUpdates({ source: 'startup', force: false }, function () {});
    });
  }

  if (typeof chrome !== 'undefined' && chrome.alarms && chrome.alarms.onAlarm) {
    chrome.alarms.onAlarm.addListener(function (alarm) {
      if (!alarm || alarm.name !== UPDATE_ALARM) return;
      checkForUpdates({ source: 'alarm', force: false }, function () {});
    });
  }

  if (typeof chrome !== 'undefined' && chrome.notifications && chrome.notifications.onClicked) {
    chrome.notifications.onClicked.addListener(function (notifId) {
      if (typeof notifId === 'string' && notifId.indexOf('ats-update-') === 0) {
        openOfficialReleasePage(function () {});
      }
    });
  }

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener(function (changes, areaName) {
      if (areaName && areaName !== 'local') return;
      if (changes && changes[SETTINGS_KEY]) {
        settingsCache = mergeSettings(changes[SETTINGS_KEY].newValue || {});
        settingsLoaded = true;
        // Icons react immediately to master switch or settings toggles.
        refreshAllTabs({ allowRetry: false });
      }
      if (changes && changes[UPDATE_KEY]) {
        updateStateCache = normalizeUpdateState(changes[UPDATE_KEY].newValue || defaultUpdateState());
        refreshBadgeAfterUpdateChange();
      }
    });
  }

  // ---------------- Tabs lifecycle (event-driven, zero polling) ----------------
  function safeTabListener(name, handler) {
    try {
      if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs[name] &&
          typeof chrome.tabs[name].addListener === 'function') {
        chrome.tabs[name].addListener(handler);
      }
    } catch (e) { /* ignore */ }
  }

  safeTabListener('onUpdated', function (tabId, changeInfo, tab) {
    changeInfo = changeInfo || {};
    // Ignore favicon/title-only updates so busy AI pages do not cause churn.
    if (!changeInfo.url && changeInfo.status !== 'loading' && changeInfo.status !== 'complete') return;
    var url = (changeInfo.url) || (tab && tab.url) || (tabStates[tabId] && tabStates[tabId].url) || '';
    if (changeInfo.status === 'loading' || changeInfo.url) {
      clearRetry(tabId);
      nextSeq(tabId);
      ensureSettingsLoaded(function (settings) {
        var injectable = isInjectableUrl(url);
        var visual = visualForInput({
          enabled: settings.enabled !== false,
          url: url,
          injectable: injectable,
          starting: true
        });
        applyVisual(tabId, Object.assign(visual, { url: url }));
      });
    }
    if (changeInfo.status === 'complete' || changeInfo.url) {
      refreshTabStatus(tabId, { url: url, allowRetry: true }, function () {});
    }
  });

  safeTabListener('onActivated', function (info) {
    if (!info || typeof info.tabId !== 'number') return;
    refreshTabStatus(info.tabId, { allowRetry: true }, function () {});
  });

  safeTabListener('onRemoved', function (tabId) {
    clearRetry(tabId);
    nextSeq(tabId);
    delete tabStates[tabId];
  });

  safeTabListener('onReplaced', function (addedTabId, removedTabId) {
    clearRetry(removedTabId);
    nextSeq(removedTabId);
    delete tabStates[removedTabId];
    refreshTabStatus(addedTabId, { allowRetry: true }, function () {});
  });

  // ---------------- Message bridge ----------------
  var ALLOWED_PAGES = ['dashboard.html', 'settings.html', 'compare.html'];

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || typeof msg.type !== 'string') return false;

      if (msg.type === 'ats.openPage') {
        var page = String(msg.page || '');
        if (ALLOWED_PAGES.indexOf(page) !== -1 && typeof chrome.tabs !== 'undefined' && chrome.tabs.create) {
          chrome.tabs.create({ url: chrome.runtime.getURL('src/pages/' + page) });
          sendResponse({ ok: true });
        } else {
          sendResponse({ ok: false });
        }
        return true;
      }

      if (msg.type === 'ats.getActiveTabInfo') {
        if (typeof chrome.tabs !== 'undefined' && chrome.tabs.query) {
          chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
            if (!tabs || !tabs.length) {
              sendResponse({ ok: false });
              return;
            }
            var tab = tabs[0];
            var url = tab.url || '';
            var pEntry = detectPlatformEntry(url);
            sendResponse({
              ok: true,
              tabId: tab.id,
              url: url,
              platform: pEntry ? pEntry.id : null,
              platformName: pEntry ? pEntry.name : null,
              supported: isInjectableUrl(url)
            });
          });
          return true;
        }
        sendResponse({ ok: false });
        return true;
      }

      if (msg.type === 'ats.getStatusForTab') {
        var runWithTabId = function (tabId, hintUrl) {
          if (tabId === undefined || tabId === null) {
            sendResponse({ ok: false, error: 'no-active-tab' });
            return;
          }
          refreshTabStatus(tabId, { url: hintUrl, allowRetry: true }, function (status) {
            sendResponse(status);
          });
        };
        if (typeof msg.tabId === 'number') {
          runWithTabId(msg.tabId, msg.url);
        } else if (chrome.tabs && typeof chrome.tabs.query === 'function') {
          chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
            var t = tabs && tabs[0];
            runWithTabId(t ? t.id : null, t ? t.url : '');
          });
        }
        return true;
      }

      // Content script pushes transition updates (no prompt text included).
      if (msg.type === 'ats.statusReport') {
        var tabId = sender && sender.tab ? sender.tab.id : null;
        var senderUrl = sender && sender.url ? sender.url : (msg.status && msg.status.url) || '';
        if (typeof tabId === 'number') {
          ensureSettingsLoaded(function (settings) {
            if (settings.enabled === false || (msg.status && msg.status.state === 'disabled')) {
              applyVisual(tabId, Object.assign(visualForInput({ enabled: false, url: senderUrl }), { url: senderUrl }));
            } else {
              var pEntry = detectPlatformEntry(senderUrl);
              var injectable = senderUrl ? isInjectableUrl(senderUrl) : true;
              applyVisual(tabId, Object.assign(visualForInput({
                enabled: true,
                url: senderUrl,
                injectable: injectable,
                reachable: true,
                csStatus: msg.status || {},
                platformEntry: pEntry
              }), { url: senderUrl }));
            }
          });
        }
        sendResponse({ ok: true });
        return true;
      }

      if (msg.type === 'ats.getPlatformCatalog') {
        var P = getPlatformsApi();
        var list = P ? P.list.map(function (p) {
          return { id: p.id, name: p.name, urlPatterns: p.urlPatterns, tokenizer: p.tokenizer };
        }) : FALLBACK_PLATFORMS.map(function (f) {
          return { id: f.id, name: f.name, urlPatterns: [f.pattern], tokenizer: f.id };
        });
        sendResponse({ ok: true, platforms: list });
        return true;
      }

      if (msg.type === 'ats.update.getState') {
        loadUpdateState(function () {
          sendResponse({ ok: true, state: getPublicUpdateState() });
        });
        return true;
      }

      if (msg.type === 'ats.update.check') {
        checkForUpdates({ force: !!msg.force, source: msg.source || 'message' }, function (result) {
          sendResponse(Object.assign({ state: getPublicUpdateState() }, result || {}));
        });
        return true;
      }

      if (msg.type === 'ats.update.openRelease') {
        openOfficialReleasePage(function (r) { sendResponse(r || { ok: true }); });
        return true;
      }

      if (msg.type === 'ats.update.browserCheck') {
        requestBrowserUpdateCheck(function (r) {
          // If browser reports update_available, reflect installation-required state.
          if (r && r.ok && r.status === 'update_available') {
            saveUpdateState({ status: 'Installation required', lastError: null }, function () {
              refreshBadgeAfterUpdateChange();
              sendResponse(Object.assign({ state: getPublicUpdateState() }, r));
            });
            return;
          }
          sendResponse(Object.assign({ state: getPublicUpdateState() }, r));
        });
        return true;
      }

      if (msg.type === 'ats.update.setState') {
        // Only allow a safe whitelist of fields from trusted extension pages.
        var allowed = {};
        var src = msg.patch && typeof msg.patch === 'object' ? msg.patch : {};
        ['status', 'lastError', 'downloadVerifiedVersion', 'downloadFileId', 'lastDownloadAt'].forEach(function (k) {
          if (Object.prototype.hasOwnProperty.call(src, k)) allowed[k] = src[k];
        });
        if (Object.prototype.hasOwnProperty.call(allowed, 'status')) {
          var allowedStatuses = ['Checking', 'Up to date', 'Update available', 'Downloading', 'Download ready', 'Installation required', 'Error', 'Offline', 'unknown'];
          if (allowedStatuses.indexOf(allowed.status) === -1) delete allowed.status;
        }
        saveUpdateState(allowed, function () {
          refreshBadgeAfterUpdateChange();
          sendResponse({ ok: true, state: getPublicUpdateState() });
        });
        return true;
      }

      return false;
    });
  }

  // Initialize worker state on cold start / service worker wake-up (no polling).
  ensureSettingsLoaded(function () {
    loadUpdateState(function () {
      applyGlobalDefault();
      scheduleUpdateAlarm();
    });
  });

  // Expose non-sensitive internals for automated tests.
  try {
    (typeof globalThis !== 'undefined' ? globalThis : self).__ATS_BG_TEST__ = {
      visualForInput: visualForInput,
      isInjectableUrl: isInjectableUrl,
      detectPlatformEntry: detectPlatformEntry,
      refreshTabStatus: refreshTabStatus,
      getTabStates: function () { return tabStates; },
      getUpdateState: function () { return getPublicUpdateState(); },
      checkForUpdates: checkForUpdates,
      _setUpdateStateCache: function (s) { updateStateCache = normalizeUpdateState(s); },
      _getUpdateConfig: getUpdateConfig
    };
  } catch (e) { /* ignore */ }
})();
