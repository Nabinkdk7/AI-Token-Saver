'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_FILES, SRC } = require('./helpers/loadExtension');

const ROOT = path.resolve(SRC, '..');

const CORE_ORDER = [
  'core/localTokenizer.js',
  'core/tokenEstimator.js',
  'core/contentClassifier.js',
  'core/validationEngine.js',
  'core/promptAnalyzer.js',
  'core/promptOptimizer.js',
  'core/behaviorTester.js'
];

function listFilesRecursive(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full));
    else out.push(full);
  }
  return out;
}

function htmlScriptSrcs(relHtml) {
  const html = fs.readFileSync(path.join(ROOT, relHtml), 'utf8');
  const re = /<script\s+src="([^"]+)"><\/script>/g;
  const srcs = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    const abs = path.resolve(path.dirname(path.join(ROOT, relHtml)), m[1]);
    srcs.push(path.relative(SRC, abs).replace(/\\/g, '/'));
  }
  return srcs;
}

test('script load order is consistent across manifest, test loader and HTML entry points', () => {
  // Test loader DEFAULT_FILES.
  assert.deepEqual(DEFAULT_FILES.slice(0, CORE_ORDER.length), CORE_ORDER, 'loadExtension DEFAULT_FILES core prefix order');

  // manifest.json content_scripts.
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.ok(!manifest.background || manifest.background.type !== 'module', 'service worker is a classic script, not an ES module');
  for (const cs of manifest.content_scripts) {
    const normalized = cs.js.map((p) => p.replace(/^src\//, ''));
    assert.deepEqual(normalized.slice(0, CORE_ORDER.length), CORE_ORDER, 'manifest content_scripts core prefix order');
    assert.ok(normalized.indexOf('core/storageManager.js') > normalized.indexOf('core/behaviorTester.js'));
    assert.equal(normalized[normalized.length - 1], 'content/contentScript.js', 'contentScript.js loads last');
  }

  // HTML pages that load the full core stack.
  for (const page of ['src/popup/popup.html', 'src/pages/compare.html']) {
    const scripts = htmlScriptSrcs(page);
    assert.deepEqual(scripts.slice(0, CORE_ORDER.length), CORE_ORDER, page + ' core script prefix order');
    const idx = (rel) => scripts.indexOf(rel);
    assert.ok(idx('core/storageManager.js') > idx('core/behaviorTester.js'), page + ': storageManager after core');
    const pageScript = scripts[scripts.length - 1];
    assert.ok(idx('core/promptOptimizer.js') < scripts.length - 1, page + ': promptOptimizer before page script');
    assert.ok(idx('core/behaviorTester.js') < idx(pageScript), page + ': behaviorTester before ' + pageScript);
  }

  // Settings page only needs storageManager before settings.js.
  const settingsScripts = htmlScriptSrcs('src/pages/settings.html');
  assert.deepEqual(settingsScripts, ['core/storageManager.js', 'pages/settings.js']);

  // Every <script src> target exists on disk and is a classic script tag (no type="module").
  for (const page of ['src/popup/popup.html', 'src/pages/compare.html', 'src/pages/settings.html']) {
    const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
    assert.ok(!/type\s*=\s*["']module["']/.test(html), page + ' has no module scripts');
    for (const rel of htmlScriptSrcs(page)) {
      assert.ok(fs.existsSync(path.join(SRC, rel)), page + ' script exists: ' + rel);
    }
  }
});

test('every file under src/ is strictly ASCII-only (no literal non-ASCII characters or BOM)', () => {
  const files = listFilesRecursive(SRC);
  assert.ok(files.length > 20, 'sanity: walked src tree');
  const offenders = [];
  for (const f of files) {
    const buf = fs.readFileSync(f);
    for (let i = 0; i < buf.length; i++) {
      if (buf[i] > 127) {
        offenders.push(path.relative(ROOT, f) + ' (byte 0x' + buf[i].toString(16) + ' at offset ' + i + ')');
        break;
      }
    }
  }
  assert.deepEqual(offenders, [], 'non-ASCII files found (use \\uXXXX escapes in src/): ' + offenders.join('; '));
});

test('classic scripts attach to global AI and do not use eval, new Function or remote script URLs', () => {
  const jsFiles = listFilesRecursive(SRC).filter((f) => f.endsWith('.js'));
  const offenders = [];
  for (const f of jsFiles) {
    const code = fs.readFileSync(f, 'utf8');
    if (/\beval\s*\(/.test(code)) offenders.push(path.relative(ROOT, f) + ': eval()');
    if (/new\s+Function\s*\(/.test(code)) offenders.push(path.relative(ROOT, f) + ': new Function()');
    if (/createElement\(\s*['"]script['"]\s*\)/.test(code)) offenders.push(path.relative(ROOT, f) + ': dynamic <script> injection');
    if (/^import\s+[\w*{]/m.test(code) || /^export\s+(default|const|let|function|class)\b/m.test(code)) {
      offenders.push(path.relative(ROOT, f) + ': ES module syntax');
    }
  }
  assert.deepEqual(offenders, [], offenders.join('; '));
});
