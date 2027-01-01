/**
 * build.mjs
 * Production build and packaging script for AI Token Saver (zero dependencies).
 *
 * 1. Validates manifest.json and every file it references.
 * 2. Validates every HTML page's <script src> and <link href> references.
 * 3. Syntax-checks all JavaScript files and enforces MV3 constraints
 *    (no remote scripts, no eval()).
 * 4. Copies the extension into dist/ai-token-saver/ (unpacked loadable folder).
 * 5. Produces dist/ai-token-saver-<version>.zip with manifest.json at the
 *    ZIP root, ready to upload to the Chrome Web Store.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');
const UNPACKED = path.join(DIST, 'ai-token-saver');

function readJSON(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

function assert(cond, msg) {
  if (!cond) {
    console.error('BUILD ERROR: ' + msg);
    process.exit(1);
  }
}

// ---------------------------------------------------------------------
// 1. Collect and validate referenced files
// ---------------------------------------------------------------------
const manifest = readJSON('manifest.json');
assert(manifest.manifest_version === 3, 'manifest_version must be 3');
assert(typeof manifest.name === 'string' && manifest.name.length > 0, 'manifest.name required');
assert(typeof manifest.version === 'string' && /^\d+\.\d+\.\d+/.test(manifest.version), 'semantic manifest.version required');

const referenced = new Set(['manifest.json']);
function addRef(rel, from) {
  assert(typeof rel === 'string' && rel.length > 0, `Empty reference in ${from}`);
  assert(!/^https?:\/\//i.test(rel), `Remote URL reference "${rel}" is not allowed (${from})`);
  const norm = rel.replace(/^\.\//, '').replace(/\//g, path.sep);
  const abs = path.join(ROOT, norm);
  assert(fs.existsSync(abs) && fs.statSync(abs).isFile(), `Missing referenced file "${rel}" (referenced by ${from})`);
  referenced.add(rel.replace(/\\/g, '/'));
}

if (manifest.icons) {
  for (const [size, p] of Object.entries(manifest.icons)) addRef(p, `icons.${size}`);
}
if (manifest.action) {
  if (manifest.action.default_popup) addRef(manifest.action.default_popup, 'action.default_popup');
  if (manifest.action.default_icon) {
    const icons = typeof manifest.action.default_icon === 'string' ? [manifest.action.default_icon] : Object.values(manifest.action.default_icon);
    icons.forEach((p) => addRef(p, 'action.default_icon'));
  }
}
for (const stateDir of ['active', 'disabled', 'error', 'unsupported']) {
  for (const size of [16, 48, 128]) {
    addRef(`icons/${stateDir}/icon${size}.png`, `state icon (${stateDir}/${size})`);
  }
}
assert(Array.isArray(manifest.permissions), 'permissions array required');
assert(!manifest.permissions.includes('tabs'), 'Broad "tabs" permission is not allowed');
assert(Array.isArray(manifest.host_permissions), 'host_permissions array required');
assert(!manifest.host_permissions.includes('<all_urls>'), '<all_urls> host permission is forbidden');
for (const hp of manifest.host_permissions) {
  assert(/^https:\/\/[a-z0-9.-]+\//i.test(hp) && hp !== 'https://*/*', `Host permission too broad or non-HTTPS: ${hp}`);
}

if (manifest.options_page) addRef(manifest.options_page, 'options_page');
if (manifest.background && manifest.background.service_worker) {
  addRef(manifest.background.service_worker, 'background.service_worker');
}
for (const cs of manifest.content_scripts || []) {
  (cs.js || []).forEach((p) => addRef(p, 'content_scripts.js'));
  (cs.css || []).forEach((p) => addRef(p, 'content_scripts.css'));
}

// Include every HTML page and its script/style dependencies (even pages not in manifest)
function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const allSrcFiles = walk(path.join(ROOT, 'src')).map((p) => path.relative(ROOT, p).replace(/\\/g, '/'));
for (const rel of allSrcFiles) {
  referenced.add(rel);
  if (rel.endsWith('.html')) {
    const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const baseDir = path.dirname(path.join(ROOT, rel));
    const attrRe = /<(script|link)\b[^>]*?(src|href)\s*=\s*["']([^"']+)["'][^>]*>/gi;
    let m;
    while ((m = attrRe.exec(html)) !== null) {
      const url = m[3];
      if (/^(https?:|data:|#)/i.test(url)) {
        assert(!/^https?:/i.test(url), `Remote resource "${url}" in ${rel} is forbidden`);
        continue;
      }
      const abs = path.resolve(baseDir, url);
      assert(fs.existsSync(abs), `Missing HTML asset "${url}" referenced by ${rel}`);
      referenced.add(path.relative(ROOT, abs).replace(/\\/g, '/'));
    }
    assert(!/<script[^>]*>[^<]+<\/script>/i.test(html), `Inline script body found in ${rel} (MV3 CSP violation)`);
  }
}

// Also include icons directory assets
for (const f of walk(path.join(ROOT, 'icons'))) {
  referenced.add(path.relative(ROOT, f).replace(/\\/g, '/'));
}

// ---------------------------------------------------------------------
// 2. Syntax & policy checks on JS
// ---------------------------------------------------------------------
const jsFiles = [...referenced].filter((f) => f.endsWith('.js')).sort();
for (const rel of jsFiles) {
  const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  try {
    new vm.Script(code, { filename: rel });
  } catch (err) {
    assert(false, `Syntax error in ${rel}: ${err.message}`);
  }
  assert(!/\beval\s*\(/.test(code), `eval() found in ${rel}`);
  assert(!/new\s+Function\s*\(/.test(code), `new Function() found in ${rel}`);
}
console.log(`Validated ${jsFiles.length} JavaScript files (syntax + MV3 policy checks passed).`);

// ---------------------------------------------------------------------
// 3. Copy to dist/ai-token-saver
// ---------------------------------------------------------------------
fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(UNPACKED, { recursive: true });

for (const extra of ['LICENSE']) {
  if (fs.existsSync(path.join(ROOT, extra))) referenced.add(extra);
}

const sortedFiles = [...referenced].sort();
for (const rel of sortedFiles) {
  const dest = path.join(UNPACKED, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(ROOT, rel), dest);
}
console.log(`Copied ${sortedFiles.length} files to ${path.relative(ROOT, UNPACKED)}/`);

// ---------------------------------------------------------------------
// 4. Dependency-free ZIP writer (deflate, CRC-32, UTF-8 entry names)
// ---------------------------------------------------------------------
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const time = ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | ((date.getSeconds() >> 1) & 31);
  const d = (((year - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31);
  return { time, date: d };
}

function createZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const now = dosDateTime(new Date());

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const data = entry.data;
    const crc = crc32(data);
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = compressed.length < data.length;
    const method = useDeflate ? 8 : 0;
    const stored = useDeflate ? compressed : data;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header signature
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 flag
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(now.time, 10);
    local.writeUInt16LE(now.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    localParts.push(local, nameBuf, stored);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // central directory signature
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8); // UTF-8 flag
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(now.time, 12);
    central.writeUInt16LE(now.date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk number
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42); // relative offset of local header
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + stored.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

const zipEntries = sortedFiles.map((rel) => ({
  name: rel,
  data: fs.readFileSync(path.join(ROOT, rel))
}));
const zipBuffer = createZip(zipEntries);

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Versioned ZIP (archive artifact)
const versionedZipName = `ai-token-saver-${manifest.version}.zip`;
const versionedZipPath = path.join(DIST, versionedZipName);
fs.writeFileSync(versionedZipPath, zipBuffer);

// Stable release ZIP (GitHub release asset / repo file name requested by user)
const stableZipName = 'AI-Token-Saver.zip';
const stableZipPath = path.join(DIST, stableZipName);
fs.writeFileSync(stableZipPath, zipBuffer);

const checksumHex = sha256(zipBuffer);
const checksumLine = `${checksumHex}  ${stableZipName}`;
const checksumPath = path.join(DIST, 'AI-Token-Saver.zip.sha256');
fs.writeFileSync(checksumPath, checksumLine + '\n', 'utf8');

const releaseNotesPath = path.join(DIST, 'RELEASE-NOTES.md');
const releaseNotes = `# AI Token Saver v${manifest.version}\n\n## Release asset\n- ${stableZipName}\n- SHA-256: \`${checksumHex}\`\n\n## Verification\n\`\`\`text\n${checksumLine}\n\`\`\`\n\n## Notes\n- Official release asset for the configured GitHub repository.\n- For unpacked/manual installs: download the ZIP, verify checksum, extract, replace the extension folder, then reload in chrome://extensions or edge://extensions.\n- Browser/store installs update only through the browser's official extension update flow.\n`;
fs.writeFileSync(releaseNotesPath, releaseNotes, 'utf8');

// Public GitHub repository structure requested by user: only ZIP + README.md
const githubRepoDir = path.join(DIST, 'github-repo');
fs.mkdirSync(githubRepoDir, { recursive: true });
fs.copyFileSync(stableZipPath, path.join(githubRepoDir, stableZipName));
fs.copyFileSync(path.join(ROOT, 'README.md'), path.join(githubRepoDir, 'README.md'));

console.log(`Wrote ${path.relative(ROOT, versionedZipPath)} (${zipBuffer.length} bytes, ${zipEntries.length} entries).`);
console.log(`Wrote ${path.relative(ROOT, stableZipPath)} (${zipBuffer.length} bytes).`);
console.log(`Wrote ${path.relative(ROOT, checksumPath)} (SHA-256: ${checksumHex}).`);
console.log(`Wrote ${path.relative(ROOT, releaseNotesPath)}.`);
console.log(`Wrote ${path.relative(ROOT, githubRepoDir)} (public repo: AI-Token-Saver.zip + README.md).`);
console.log('Build complete.');
