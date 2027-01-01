'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

function loadUpdateManager(extra) {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const code = fs.readFileSync(path.join(__dirname, '..', 'src', 'core', 'updateManager.js'), 'utf8');
  const sandbox = Object.assign({ console, URL, Date, Math, JSON, Promise, setTimeout, clearTimeout, globalThis: {} }, extra || {});
  sandbox.self = sandbox.globalThis;
  sandbox.globalThis.globalThis = sandbox.globalThis;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'updateManager.js' });
  return sandbox.globalThis.AI.UpdateManager;
}

test('semver parsing and comparison work for release tags', () => {
  const U = loadUpdateManager();
  const p = U.parseSemver('v1.2.3');
  assert.equal(p.major, 1);
  assert.equal(p.minor, 2);
  assert.equal(p.patch, 3);
  assert.equal(p.prerelease, '');
  assert.equal(p.raw, '1.2.3');
  assert.equal(U.parseSemver('foo'), null);
  assert.equal(U.compareSemver('1.0.0', '1.0.0'), 0);
  assert.equal(U.compareSemver('1.0.1', '1.0.0'), 1);
  assert.equal(U.compareSemver('1.1.0', '1.0.9'), 1);
  assert.equal(U.compareSemver('2.0.0', '1.9.9'), 1);
  assert.equal(U.compareSemver('1.0.0', '1.0.1'), -1);
  assert.equal(U.isNewerVersion('1.1.0', '1.0.0'), true);
  assert.equal(U.isNewerVersion('1.0.0', '1.0.0'), false);
  assert.equal(U.isNewerVersion('0.9.9', '1.0.0'), false);
});

test('update config normalizes owner/repo and builds official GitHub URLs', () => {
  const U = loadUpdateManager();
  const cfg = U.getConfig({ GITHUB_OWNER: 'octocat', GITHUB_REPO: 'AI-Token-Saver' });
  assert.equal(cfg.GITHUB_OWNER, 'octocat');
  assert.equal(cfg.GITHUB_REPO, 'AI-Token-Saver');
  assert.equal(U.getLatestReleaseApiUrl(cfg), 'https://api.github.com/repos/octocat/AI-Token-Saver/releases/latest');
  assert.equal(U.getLatestReleasePageUrl(cfg), 'https://github.com/octocat/AI-Token-Saver/releases/latest');
  assert.equal(U.isOfficialApiUrl('https://api.github.com/repos/octocat/AI-Token-Saver/releases/latest', cfg), true);
  assert.equal(U.isOfficialApiUrl('https://api.github.com/repos/evil/AI-Token-Saver/releases/latest', cfg), false);
  assert.equal(U.isOfficialGitHubDownloadUrl('https://github.com/octocat/AI-Token-Saver/releases/download/v1.1.0/AI-Token-Saver.zip', cfg), true);
  assert.equal(U.isOfficialGitHubDownloadUrl('https://objects.githubusercontent.com/something', cfg), true);
  assert.equal(U.isOfficialGitHubDownloadUrl('https://example.com/AI-Token-Saver.zip', cfg), false);
});

test('validateReleasePayload accepts only official latest release with required ZIP asset', () => {
  const U = loadUpdateManager();
  const cfg = U.getConfig({ GITHUB_OWNER: 'octocat', GITHUB_REPO: 'AI-Token-Saver' });
  const payload = {
    tag_name: 'v1.2.0',
    name: 'AI Token Saver 1.2.0',
    html_url: 'https://github.com/octocat/AI-Token-Saver/releases/tag/v1.2.0',
    draft: false,
    prerelease: false,
    published_at: '2026-03-01T00:00:00Z',
    body: 'Release notes\nSHA256: ' + 'a'.repeat(64),
    assets: [
      {
        name: 'AI-Token-Saver.zip',
        browser_download_url: 'https://github.com/octocat/AI-Token-Saver/releases/download/v1.2.0/AI-Token-Saver.zip',
        size: 1234
      },
      {
        name: 'AI-Token-Saver.zip.sha256',
        browser_download_url: 'https://github.com/octocat/AI-Token-Saver/releases/download/v1.2.0/AI-Token-Saver.zip.sha256',
        size: 100
      }
    ]
  };
  const v = U.validateReleasePayload(payload, cfg);
  assert.equal(v.ok, true);
  assert.equal(v.release.version, '1.2.0');
  assert.equal(v.release.tag, 'v1.2.0');
  assert.equal(v.release.assetUrl.includes('/octocat/AI-Token-Saver/'), true);
  assert.equal(v.release.checksum, 'a'.repeat(64));

  const badOwner = JSON.parse(JSON.stringify(payload));
  badOwner.html_url = 'https://github.com/evil/AI-Token-Saver/releases/tag/v1.2.0';
  assert.equal(U.validateReleasePayload(badOwner, cfg).ok, false);

  const badAsset = JSON.parse(JSON.stringify(payload));
  badAsset.assets[0].browser_download_url = 'https://evil.example/AI-Token-Saver.zip';
  assert.equal(U.validateReleasePayload(badAsset, cfg).ok, false);

  const missingZip = JSON.parse(JSON.stringify(payload));
  missingZip.assets = [];
  const missing = U.validateReleasePayload(missingZip, cfg);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /AI-Token-Saver\.zip/);
});

test('checkForUpdates compares installed and latest release versions', async () => {
  const U = loadUpdateManager();
  const cfg = U.getConfig({ GITHUB_OWNER: 'octocat', GITHUB_REPO: 'AI-Token-Saver' });
  const payload = {
    tag_name: 'v1.2.0',
    html_url: 'https://github.com/octocat/AI-Token-Saver/releases/tag/v1.2.0',
    draft: false,
    prerelease: false,
    body: 'Improvements',
    assets: [
      { name: 'AI-Token-Saver.zip', browser_download_url: 'https://github.com/octocat/AI-Token-Saver/releases/download/v1.2.0/AI-Token-Saver.zip', size: 10 }
    ]
  };
  const fetchFn = async () => ({ ok: true, status: 200, json: async () => payload, headers: { get() { return null; } } });
  const newer = await U.checkForUpdates({ config: cfg, installedVersion: '1.1.0', fetchFn });
  assert.equal(newer.ok, true);
  assert.equal(newer.updateAvailable, true);
  assert.equal(newer.status, 'Update available');

  const same = await U.checkForUpdates({ config: cfg, installedVersion: '1.2.0', fetchFn });
  assert.equal(same.ok, true);
  assert.equal(same.updateAvailable, false);
  assert.equal(same.status, 'Up to date');
});

test('checkForUpdates handles GitHub rate limit and offline errors clearly', async () => {
  const U = loadUpdateManager();
  const cfg = U.getConfig({ GITHUB_OWNER: 'octocat', GITHUB_REPO: 'AI-Token-Saver' });

  const rateLimited = await U.checkForUpdates({
    config: cfg,
    installedVersion: '1.0.0',
    fetchFn: async () => ({ ok: false, status: 403, json: async () => ({}), headers: { get(name) { return name === 'x-ratelimit-remaining' ? '0' : null; } } })
  });
  assert.equal(rateLimited.ok, false);
  assert.equal(rateLimited.status, 'Error');
  assert.match(rateLimited.error, /rate limit/i);

  const offline = await U.checkForUpdates({
    config: cfg,
    installedVersion: '1.0.0',
    fetchFn: async () => { throw new Error('Failed to fetch'); }
  });
  assert.equal(offline.ok, false);
  assert.equal(offline.status, 'Offline');
  assert.match(offline.error, /internet|offline|github/i);
});

test('checksum extraction and verification detect tampered downloads', async () => {
  const { webcrypto } = require('node:crypto');
  const U = loadUpdateManager({ crypto: webcrypto, globalThis: { crypto: webcrypto } });
  const text = 'AI-Token-Saver.zip SHA256: ' + 'b'.repeat(64);
  assert.equal(U.extractSha256(text), 'b'.repeat(64));

  const bytes = new TextEncoder().encode('hello');
  const hash = await U.sha256Hex(bytes.buffer);
  const ok = await U.verifyChecksum(bytes.buffer, hash);
  assert.equal(ok.ok, true);

  await assert.rejects(() => U.verifyChecksum(bytes.buffer, 'c'.repeat(64)), /Checksum mismatch/);
  await assert.rejects(() => U.verifyChecksum(bytes.buffer, ''), /Missing or invalid SHA-256/);
});
