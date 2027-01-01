/**
 * updateManager.js
 * GitHub Releases update check, version comparison, and secure download helpers.
 * Classic script (no modules). Attaches AI.UpdateManager.
 *
 * Security:
 * - Only accepts releases/assets from the configured GitHub owner/repo.
 * - Uses HTTPS GitHub API/releases URLs only.
 * - Validates version tags (semver) and asset filename.
 * - Verifies SHA-256 checksum before marking a download as verified.
 * - Never executes downloaded code and never auto-installs packages.
 */
(function (global) {
  'use strict';

  var AI = global.AI || (global.AI = {});

  var DEFAULTS = {
    GITHUB_OWNER: 'Nabinkdk7',
    GITHUB_REPO: 'AI-Token-Saver',
    ASSET_NAME: 'AI-Token-Saver.zip',
    CHECKSUM_ASSET_NAME: 'AI-Token-Saver.zip.sha256',
    // Minimum interval between automatic checks (ms). 30 minutes.
    MIN_CHECK_INTERVAL_MS: 30 * 60 * 1000,
    // Alarm period for periodic checks (minutes). 6 hours.
    ALARM_PERIOD_MINUTES: 360
  };

  var UPDATE_KEY = 'ats.update';
  var ALARM_NAME = 'ats-update-check';

  var STATUS = {
    CHECKING: 'Checking',
    UP_TO_DATE: 'Up to date',
    UPDATE_AVAILABLE: 'Update available',
    DOWNLOADING: 'Downloading',
    DOWNLOAD_READY: 'Download ready',
    INSTALLATION_REQUIRED: 'Installation required',
    ERROR: 'Error',
    OFFLINE: 'Offline'
  };

  function now() { return Date.now(); }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj || {}));
  }

  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  function trimSlash(s) { return String(s || '').replace(/\/+$/, ''); }

  function normalizeOwner(owner) {
    var v = String(owner || '').trim();
    // Allow only GitHub-safe owner names.
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(v)) return DEFAULTS.GITHUB_OWNER;
    return v;
  }

  function normalizeRepo(repo) {
    var v = String(repo || '').trim();
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(v)) return DEFAULTS.GITHUB_REPO;
    return v;
  }

  function getConfig(overrides) {
    var o = isPlainObject(overrides) ? overrides : {};
    var owner = normalizeOwner(o.GITHUB_OWNER || o.owner || DEFAULTS.GITHUB_OWNER);
    var repo = normalizeRepo(o.GITHUB_REPO || o.repo || DEFAULTS.GITHUB_REPO);
    return {
      GITHUB_OWNER: owner,
      GITHUB_REPO: repo,
      ASSET_NAME: String(o.ASSET_NAME || DEFAULTS.ASSET_NAME),
      CHECKSUM_ASSET_NAME: String(o.CHECKSUM_ASSET_NAME || DEFAULTS.CHECKSUM_ASSET_NAME),
      MIN_CHECK_INTERVAL_MS: typeof o.MIN_CHECK_INTERVAL_MS === 'number' ? o.MIN_CHECK_INTERVAL_MS : DEFAULTS.MIN_CHECK_INTERVAL_MS,
      ALARM_PERIOD_MINUTES: typeof o.ALARM_PERIOD_MINUTES === 'number' ? o.ALARM_PERIOD_MINUTES : DEFAULTS.ALARM_PERIOD_MINUTES
    };
  }

  function getRepoApiBase(config) {
    var c = getConfig(config);
    return 'https://api.github.com/repos/' + encodeURIComponent(c.GITHUB_OWNER) + '/' + encodeURIComponent(c.GITHUB_REPO);
  }

  function getLatestReleaseApiUrl(config) {
    return getRepoApiBase(config) + '/releases/latest';
  }

  function getReleasesPageUrl(config) {
    var c = getConfig(config);
    return 'https://github.com/' + encodeURIComponent(c.GITHUB_OWNER) + '/' + encodeURIComponent(c.GITHUB_REPO) + '/releases';
  }

  function getLatestReleasePageUrl(config) {
    var c = getConfig(config);
    return 'https://github.com/' + encodeURIComponent(c.GITHUB_OWNER) + '/' + encodeURIComponent(c.GITHUB_REPO) + '/releases/latest';
  }

  function parseSemver(input) {
    if (typeof input !== 'string') return null;
    var s = input.trim();
    if (s.charAt(0) === 'v' || s.charAt(0) === 'V') s = s.slice(1);
    var m = s.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
    if (!m) return null;
    return {
      major: parseInt(m[1], 10),
      minor: parseInt(m[2], 10),
      patch: parseInt(m[3], 10),
      prerelease: m[4] || '',
      raw: m[1] + '.' + m[2] + '.' + m[3]
    };
  }

  function compareSemver(a, b) {
    var pa = parseSemver(a);
    var pb = parseSemver(b);
    if (!pa || !pb) return null;
    if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
    if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
    if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
    // Stable release ranks above prerelease when numbers equal.
    if (pa.prerelease && !pb.prerelease) return -1;
    if (!pa.prerelease && pb.prerelease) return 1;
    if (pa.prerelease === pb.prerelease) return 0;
    return pa.prerelease < pb.prerelease ? -1 : 1;
  }

  function isNewerVersion(latest, installed) {
    var cmp = compareSemver(latest, installed);
    return cmp === 1;
  }

  function normalizeVersion(input) {
    var p = parseSemver(input);
    return p ? (p.raw + (p.prerelease ? '-' + p.prerelease : '')) : null;
  }

  function isHttpsUrl(url) {
    return typeof url === 'string' && /^https:\/\//i.test(url);
  }

  function isOfficialGitHubDownloadUrl(url, config) {
    if (!isHttpsUrl(url)) return false;
    var c = getConfig(config);
    try {
      var u = new URL(url);
      var host = u.hostname.toLowerCase();
      var allowed = ['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com'];
      if (allowed.indexOf(host) === -1) return false;
      // For github.com URLs, enforce owner/repo path.
      if (host === 'github.com') {
        var prefix = '/' + c.GITHUB_OWNER + '/' + c.GITHUB_REPO + '/';
        return u.pathname.indexOf(prefix) === 0;
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function isOfficialApiUrl(url, config) {
    if (!isHttpsUrl(url)) return false;
    var c = getConfig(config);
    try {
      var u = new URL(url);
      return u.hostname.toLowerCase() === 'api.github.com' &&
        u.pathname.indexOf('/repos/' + c.GITHUB_OWNER + '/' + c.GITHUB_REPO) === 0;
    } catch (e) {
      return false;
    }
  }

  function sanitizeReleaseNotes(text) {
    if (typeof text !== 'string') return '';
    // Keep plain text; strip control chars except newlines/tabs.
    var s = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
    if (s.length > 8000) s = s.slice(0, 8000) + '\n\n[Release notes truncated]';
    return s.trim();
  }

  function pickAsset(assets, name) {
    if (!Array.isArray(assets)) return null;
    for (var i = 0; i < assets.length; i++) {
      var a = assets[i];
      if (a && typeof a.name === 'string' && a.name === name) return a;
    }
    return null;
  }

  function validateReleasePayload(payload, config) {
    var c = getConfig(config);
    if (!isPlainObject(payload)) return { ok: false, error: 'Invalid GitHub release response.' };
    if (payload.draft) return { ok: false, error: 'Latest release is a draft.' };
    if (payload.prerelease) return { ok: false, error: 'Latest release is a prerelease.' };

    var tag = typeof payload.tag_name === 'string' ? payload.tag_name.trim() : '';
    var version = normalizeVersion(tag);
    if (!version) return { ok: false, error: 'Latest release has an invalid version tag.' };

    var htmlUrl = typeof payload.html_url === 'string' ? payload.html_url : '';
    var expectedPrefix = 'https://github.com/' + c.GITHUB_OWNER + '/' + c.GITHUB_REPO + '/releases/';
    if (!isHttpsUrl(htmlUrl) || htmlUrl.indexOf(expectedPrefix) !== 0) {
      // allow api-style? no, be strict
      return { ok: false, error: 'Release URL is not from the configured GitHub repository.' };
    }

    var zipAsset = pickAsset(payload.assets, c.ASSET_NAME);
    if (!zipAsset) return { ok: false, error: 'Release is missing required asset: ' + c.ASSET_NAME + '.' };
    var assetUrl = typeof zipAsset.browser_download_url === 'string' ? zipAsset.browser_download_url : '';
    if (!isOfficialGitHubDownloadUrl(assetUrl, c)) {
      return { ok: false, error: 'Release ZIP asset URL is not a trusted GitHub download URL.' };
    }

    var checksumAsset = pickAsset(payload.assets, c.CHECKSUM_ASSET_NAME);
    var checksumUrl = checksumAsset && typeof checksumAsset.browser_download_url === 'string' ? checksumAsset.browser_download_url : null;
    if (checksumUrl && !isOfficialGitHubDownloadUrl(checksumUrl, c)) checksumUrl = null;

    // Checksum can also be embedded in release notes as "SHA256: <hex>".
    var notes = sanitizeReleaseNotes(payload.body || '');
    var embeddedChecksum = extractSha256(notes);

    return {
      ok: true,
      release: {
        version: version,
        tag: tag,
        name: typeof payload.name === 'string' ? payload.name : tag,
        releaseUrl: htmlUrl,
        assetName: zipAsset.name,
        assetUrl: assetUrl,
        assetSize: typeof zipAsset.size === 'number' ? zipAsset.size : null,
        checksumAssetUrl: checksumUrl,
        checksum: embeddedChecksum || null,
        publishedAt: typeof payload.published_at === 'string' ? payload.published_at : null,
        releaseNotes: notes,
        source: 'github-releases-latest'
      }
    };
  }

  function extractSha256(text) {
    if (typeof text !== 'string') return null;
    // Accept: SHA256: <64 hex>  or sha256 (file) = <64 hex> or bare line with hash and filename
    var m = text.match(/\bSHA-?256\s*[:=]\s*([a-fA-F0-9]{64})\b/i);
    if (m) return m[1].toLowerCase();
    m = text.match(/\b([a-fA-F0-9]{64})\s{2,}AI-Token-Saver\.zip\b/);
    if (m) return m[1].toLowerCase();
    m = text.match(/\b([a-fA-F0-9]{64})\b/);
    if (m) return m[1].toLowerCase();
    return null;
  }

  function bufferToHex(buffer) {
    var bytes = new Uint8Array(buffer);
    var hex = [];
    for (var i = 0; i < bytes.length; i++) {
      var h = bytes[i].toString(16);
      hex.push(h.length === 1 ? '0' + h : h);
    }
    return hex.join('');
  }

  function sha256Hex(arrayBuffer) {
    var subtle = (global.crypto && global.crypto.subtle) ? global.crypto.subtle : null;
    if (!subtle || typeof subtle.digest !== 'function') {
      return Promise.reject(new Error('WebCrypto SHA-256 is not available in this browser context.'));
    }
    return subtle.digest('SHA-256', arrayBuffer).then(function (hash) {
      return bufferToHex(hash);
    });
  }

  function defaultUpdateState(installedVersion) {
    return {
      installedVersion: normalizeVersion(installedVersion) || String(installedVersion || ''),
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

  function mergeUpdateState(current, patch) {
    var base = isPlainObject(current) ? clone(current) : defaultUpdateState('');
    var p = isPlainObject(patch) ? patch : {};
    for (var k in p) {
      if (Object.prototype.hasOwnProperty.call(p, k) && k !== '__proto__' && k !== 'constructor' && k !== 'prototype') {
        base[k] = p[k];
      }
    }
    return base;
  }

  function getInstalledVersion() {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function') {
        var m = chrome.runtime.getManifest();
        if (m && m.version) return String(m.version);
      }
    } catch (e) { /* ignore */ }
    return '0.0.0';
  }

  function shouldCheck(lastCheckedAt, minIntervalMs, force) {
    if (force) return true;
    if (!lastCheckedAt || typeof lastCheckedAt !== 'number') return true;
    return (now() - lastCheckedAt) >= (typeof minIntervalMs === 'number' ? minIntervalMs : DEFAULTS.MIN_CHECK_INTERVAL_MS);
  }

  function formatTime(ts) {
    if (!ts || typeof ts !== 'number') return 'Never';
    try { return new Date(ts).toLocaleString(); } catch (e) { return String(ts); }
  }

  function statusFromComparison(installedVersion, latestVersion) {
    if (!latestVersion) return STATUS.ERROR;
    if (isNewerVersion(latestVersion, installedVersion)) return STATUS.UPDATE_AVAILABLE;
    return STATUS.UP_TO_DATE;
  }

  function isOfflineError(err) {
    var msg = String(err && err.message || err || '').toLowerCase();
    return msg.indexOf('failed to fetch') !== -1 ||
      msg.indexOf('network') !== -1 ||
      msg.indexOf('offline') !== -1 ||
      msg.indexOf('internet') !== -1;
  }

  function fetchJson(url, fetchFn, headers) {
    var f = typeof fetchFn === 'function' ? fetchFn : (typeof fetch === 'function' ? fetch.bind(global) : null);
    if (!f) return Promise.reject(new Error('Fetch API is not available.'));
    return f(url, {
      method: 'GET',
      headers: Object.assign({
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      }, headers || {}),
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'follow'
    }).then(function (res) {
      if (!res) throw new Error('No response from GitHub API.');
      if (res.status === 403) {
        // Rate limit or forbidden.
        var remaining = res.headers && res.headers.get ? res.headers.get('x-ratelimit-remaining') : null;
        if (remaining === '0') throw new Error('GitHub API rate limit reached. Please try again later.');
        throw new Error('GitHub API request was denied (HTTP 403).');
      }
      if (res.status === 404) throw new Error('No GitHub release was found for the configured repository.');
      if (!res.ok) throw new Error('GitHub API request failed (HTTP ' + res.status + ').');
      return res.json();
    });
  }

  function fetchText(url, fetchFn) {
    var f = typeof fetchFn === 'function' ? fetchFn : (typeof fetch === 'function' ? fetch.bind(global) : null);
    if (!f) return Promise.reject(new Error('Fetch API is not available.'));
    return f(url, { method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'follow' }).then(function (res) {
      if (!res || !res.ok) throw new Error('Failed to download checksum file (HTTP ' + (res ? res.status : 0) + ').');
      return res.text();
    });
  }

  function fetchArrayBuffer(url, fetchFn) {
    var f = typeof fetchFn === 'function' ? fetchFn : (typeof fetch === 'function' ? fetch.bind(global) : null);
    if (!f) return Promise.reject(new Error('Fetch API is not available.'));
    return f(url, { method: 'GET', cache: 'no-store', credentials: 'omit', redirect: 'follow' }).then(function (res) {
      if (!res || !res.ok) throw new Error('Failed to download release ZIP (HTTP ' + (res ? res.status : 0) + ').');
      return res.arrayBuffer();
    });
  }

  function checkForUpdates(options) {
    options = options || {};
    var config = getConfig(options.config);
    var installedVersion = normalizeVersion(options.installedVersion || getInstalledVersion()) || getInstalledVersion();
    var apiUrl = getLatestReleaseApiUrl(config);
    if (!isOfficialApiUrl(apiUrl, config)) {
      return Promise.resolve({ ok: false, status: STATUS.ERROR, error: 'Configured GitHub repository is invalid.' });
    }
    return fetchJson(apiUrl, options.fetchFn).then(function (payload) {
      var v = validateReleasePayload(payload, config);
      if (!v.ok) return { ok: false, status: STATUS.ERROR, error: v.error };
      var rel = v.release;
      return Promise.resolve().then(function () {
        if (rel.checksum || !rel.checksumAssetUrl) return rel.checksum;
        if (!isOfficialGitHubDownloadUrl(rel.checksumAssetUrl, config)) return null;
        return fetchText(rel.checksumAssetUrl, options.fetchFn).then(function (txt) {
          return extractSha256(txt);
        }).catch(function () { return null; });
      }).then(function (checksum) {
        if (checksum) rel.checksum = checksum;
        var status = statusFromComparison(installedVersion, rel.version);
        return {
          ok: true,
          status: status,
          installedVersion: installedVersion,
          latestVersion: rel.version,
          latestTag: rel.tag,
          releaseName: rel.name,
          releaseUrl: rel.releaseUrl,
          assetName: rel.assetName,
          assetUrl: rel.assetUrl,
          assetSize: rel.assetSize,
          checksumAssetUrl: rel.checksumAssetUrl,
          checksum: rel.checksum || null,
          publishedAt: rel.publishedAt,
          releaseNotes: rel.releaseNotes,
          checkedAt: now(),
          updateAvailable: status === STATUS.UPDATE_AVAILABLE
        };
      });
    }).catch(function (err) {
      var offline = isOfflineError(err);
      return {
        ok: false,
        status: offline ? STATUS.OFFLINE : STATUS.ERROR,
        error: offline ? 'No internet connection. Update check could not reach GitHub.' : String(err && err.message || err),
        checkedAt: now(),
        installedVersion: installedVersion
      };
    });
  }

  function verifyChecksum(arrayBuffer, expectedHex) {
    var expected = String(expectedHex || '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(expected)) {
      return Promise.reject(new Error('Missing or invalid SHA-256 checksum for this release.'));
    }
    return sha256Hex(arrayBuffer).then(function (actual) {
      if (actual !== expected) {
        throw new Error('Checksum mismatch. The downloaded file did not match the official SHA-256 checksum.');
      }
      return { ok: true, actual: actual, expected: expected };
    });
  }

  function downloadAndVerify(options) {
    options = options || {};
    var config = getConfig(options.config);
    var assetUrl = options.assetUrl;
    var checksum = options.checksum;
    if (!isOfficialGitHubDownloadUrl(assetUrl, config)) {
      return Promise.reject(new Error('Download blocked: asset URL is not from the configured official GitHub repository.'));
    }
    if (!checksum) {
      return Promise.reject(new Error('Download blocked: missing SHA-256 checksum for verification.'));
    }
    return fetchArrayBuffer(assetUrl, options.fetchFn).then(function (buf) {
      return verifyChecksum(buf, checksum).then(function (v) {
        return { ok: true, buffer: buf, checksum: v.actual, byteLength: buf.byteLength || (buf.size || 0) };
      });
    });
  }

  AI.UpdateManager = {
    DEFAULTS: DEFAULTS,
    STATUS: STATUS,
    UPDATE_KEY: UPDATE_KEY,
    ALARM_NAME: ALARM_NAME,
    getConfig: getConfig,
    getLatestReleaseApiUrl: getLatestReleaseApiUrl,
    getReleasesPageUrl: getReleasesPageUrl,
    getLatestReleasePageUrl: getLatestReleasePageUrl,
    parseSemver: parseSemver,
    compareSemver: compareSemver,
    isNewerVersion: isNewerVersion,
    normalizeVersion: normalizeVersion,
    isOfficialGitHubDownloadUrl: isOfficialGitHubDownloadUrl,
    isOfficialApiUrl: isOfficialApiUrl,
    validateReleasePayload: validateReleasePayload,
    extractSha256: extractSha256,
    sha256Hex: sha256Hex,
    verifyChecksum: verifyChecksum,
    defaultUpdateState: defaultUpdateState,
    mergeUpdateState: mergeUpdateState,
    getInstalledVersion: getInstalledVersion,
    shouldCheck: shouldCheck,
    formatTime: formatTime,
    statusFromComparison: statusFromComparison,
    checkForUpdates: checkForUpdates,
    downloadAndVerify: downloadAndVerify
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = AI.UpdateManager;
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));