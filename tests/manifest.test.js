'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel)) && fs.statSync(path.join(ROOT, rel)).isFile();
}

const EXPECTED_CONTENT_SCRIPT_MATCHES = [
  'https://chatgpt.com/*',
  'https://claude.ai/*',
  'https://gemini.google.com/*',
  'https://aistudio.google.com/*',
  'https://chat.deepseek.com/*',
  'https://copilot.microsoft.com/*',
  'https://perplexity.ai/*',
  'https://www.perplexity.ai/*'
];

const EXPECTED_HOST_PERMISSIONS = EXPECTED_CONTENT_SCRIPT_MATCHES.concat([
  'https://api.github.com/*',
  'https://github.com/*',
  'https://objects.githubusercontent.com/*',
  'https://release-assets.githubusercontent.com/*'
]);

test('manifest is valid MV3 with narrow permissions and narrow host permissions', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'AI Token Saver');
  assert.ok(Array.isArray(manifest.permissions));
  assert.deepEqual(manifest.permissions.slice().sort(), ['activeTab', 'alarms', 'downloads', 'notifications', 'scripting', 'storage']);
  assert.ok(!manifest.permissions.includes('tabs'), 'broad tabs permission not requested');
  assert.ok(!manifest.host_permissions.includes('<all_urls>'));
  assert.deepEqual(manifest.host_permissions.slice().sort(), EXPECTED_HOST_PERMISSIONS.slice().sort());
  for (const cs of manifest.content_scripts) {
    assert.deepEqual(cs.matches.slice().sort(), EXPECTED_CONTENT_SCRIPT_MATCHES.slice().sort());
    for (const h of cs.matches) {
      assert.match(h, /^https:\/\//);
      assert.ok(!h.includes('*://') && !h.startsWith('https://*'), 'no wildcard host: ' + h);
    }
  }
});

test('every file referenced by manifest.json exists', () => {
  for (const icon of Object.values(manifest.icons)) assert.ok(exists(icon), icon);
  for (const icon of Object.values(manifest.action.default_icon)) assert.ok(exists(icon), icon);
  assert.ok(exists(manifest.action.default_popup));
  assert.ok(exists(manifest.options_page));
  assert.ok(exists(manifest.background.service_worker));
  for (const cs of manifest.content_scripts) {
    for (const js of cs.js) assert.ok(exists(js), js);
    for (const css of cs.css) assert.ok(exists(css), css);
  }
});

test('icons (brand + all 4 dynamic state sets) are real PNG files with valid PNG signatures', () => {
  const allIcons = Object.values(manifest.icons).concat(Object.values(manifest.action.default_icon));
  for (const state of ['active', 'disabled', 'error', 'unsupported']) {
    for (const size of [16, 48, 128]) {
      const rel = `icons/${state}/icon${size}.png`;
      assert.ok(exists(rel), rel);
      allIcons.push(rel);
    }
  }
  for (const icon of allIcons) {
    const buf = fs.readFileSync(path.join(ROOT, icon));
    assert.deepEqual(Array.from(buf.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  }
  // State icon sets must be visually distinct files (not identical placeholders).
  const hash = (rel) => require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(ROOT, rel))).digest('hex');
  assert.notEqual(hash('icons/active/icon48.png'), hash('icons/disabled/icon48.png'));
  assert.notEqual(hash('icons/active/icon48.png'), hash('icons/error/icon48.png'));
  assert.notEqual(hash('icons/error/icon48.png'), hash('icons/unsupported/icon48.png'));
});

test('all JavaScript source files parse cleanly and contain no remote script loading or eval', () => {
  const files = manifest.content_scripts.flatMap((c) => c.js).concat([manifest.background.service_worker]);
  const extra = [
    'src/popup/popup.js', 'src/pages/dashboard.js', 'src/pages/settings.js', 'src/pages/compare.js',
    'src/core/updateManager.js'
  ];
  for (const rel of [...files, ...extra]) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    new vm.Script(code, { filename: rel });
    assert.ok(!/\beval\s*\(/.test(code), 'eval in ' + rel);
    assert.ok(!/https?:\/\/[^\s"']*\.js\b/.test(code), 'remote JS URL in ' + rel);
  }
});

test('content script load order puts core and adapters before contentScript.js', () => {
  const js = manifest.content_scripts[0].js;
  const csIdx = js.indexOf('src/content/contentScript.js');
  assert.ok(csIdx === js.length - 1, 'contentScript.js must load last');
  for (const rel of js.slice(0, csIdx)) {
    assert.ok(rel.startsWith('src/core/') || rel.startsWith('src/adapters/'));
  }
});

test('HTML pages reference only local scripts and styles (no remote code, no inline script bodies)', () => {
  const htmlFiles = [
    'src/popup/popup.html',
    'src/pages/dashboard.html',
    'src/pages/settings.html',
    'src/pages/compare.html'
  ];
  for (const rel of htmlFiles) {
    assert.ok(exists(rel), rel);
    const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
      const srcMatch = m[1].match(/src\s*=\s*["']([^"']+)["']/i);
      assert.ok(srcMatch, 'script tag without src in ' + rel);
      assert.ok(!/^https?:/i.test(srcMatch[1]), 'remote script in ' + rel);
      const resolved = path.resolve(path.dirname(path.join(ROOT, rel)), srcMatch[1]);
      assert.ok(fs.existsSync(resolved), 'missing script ' + srcMatch[1] + ' in ' + rel);
      assert.equal(m[2].trim(), '', 'inline script body in ' + rel);
    }
  }
});
