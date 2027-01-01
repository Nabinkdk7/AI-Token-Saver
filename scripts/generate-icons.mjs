/**
 * generate-icons.mjs
 * Generates all PNG icons locally with zero external dependencies
 * (pure Node.js zlib + PNG chunk encoding, supersampled anti-aliasing).
 *
 * Outputs:
 *  icons/icon{16,48,128}.png                 - Brand / store icon
 *  icons/active/icon{16,48,128}.png          - Active ON (blue -> green)
 *  icons/disabled/icon{16,48,128}.png        - Disabled OFF (grey)
 *  icons/error/icon{16,48,128}.png           - Error / warning (amber alert)
 *  icons/unsupported/icon{16,48,128}.png     - Unsupported / idle (neutral)
 *
 * Run: node scripts/generate-icons.mjs   (or npm run icons)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ICONS_DIR = path.resolve(__dirname, '..', 'icons');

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

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function distToSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const wx = px - ax, wy = py - ay;
  const len2 = vx * vx + vy * vy || 1e-6;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / len2));
  const dx = px - (ax + t * vx), dy = py - (ay + t * vy);
  return Math.sqrt(dx * dx + dy * dy);
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const v0x = cx - ax, v0y = cy - ay;
  const v1x = bx - ax, v1y = by - ay;
  const v2x = px - ax, v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const inv = 1 / (dot00 * dot11 - dot01 * dot01 || 1e-6);
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  return u >= 0 && v >= 0 && (u + v) <= 1;
}

function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const THEMES = {
  brand: {
    bgTop: '#0b1533', bgBottom: '#2b1f66', accentTop: '#2563eb',
    glyph: '#f5f8ff', ring: 'rgba(96,165,250,0.35)', badge: null
  },
  active: {
    bgTop: '#0284c7', bgBottom: '#059669', accentTop: '#38bdf8',
    glyph: '#ffffff', ring: 'rgba(255,255,255,0.35)', badge: 'green-dot'
  },
  disabled: {
    bgTop: '#52525b', bgBottom: '#3f3f46', accentTop: '#71717a',
    glyph: '#d4d4d8', ring: 'rgba(228,228,231,0.2)', badge: 'grey-dot'
  },
  error: {
    bgTop: '#7c2d12', bgBottom: '#450a0a', accentTop: '#b45309',
    glyph: '#fff7ed', ring: 'rgba(251,191,36,0.35)', badge: 'warn-triangle'
  },
  unsupported: {
    bgTop: '#1e293b', bgBottom: '#334155', accentTop: '#3b4f6b',
    glyph: '#cbd5e1', ring: 'rgba(148,163,184,0.25)', badge: null
  }
};

function drawIcon(size, theme) {
  const rgba = Buffer.alloc(size * size * 4, 0);
  const radius = size * 0.23;
  const cx = size / 2;
  const apexY = size * 0.24;
  const footY = size * 0.76;
  const halfSpan = size * 0.23;
  const barY = size * 0.58;
  const stroke = size * 0.088;

  const bgTop = hexRgb(theme.bgTop);
  const bgBot = hexRgb(theme.bgBottom);
  const glyph = hexRgb(theme.glyph);
  const badgeColor = theme.badge === 'green-dot' ? [34, 197, 94]
    : theme.badge === 'grey-dot' ? [161, 161, 170]
      : theme.badge === 'warn-triangle' ? [251, 191, 36] : null;

  // Badge geometry in bottom-right corner
  const bCx = size * 0.79, bCy = size * 0.79, bR = size * 0.205;

  const SS = 3; // supersampling grid per axis
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let outR = 0, outG = 0, outB = 0, outA = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          // Rounded rect SDF
          const qx = Math.abs(px - size / 2) - (size / 2 - 0.5 - radius);
          const qy = Math.abs(py - size / 2) - (size / 2 - 0.5 - radius);
          const sdf = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
          const cov = Math.max(0, Math.min(1, 0.5 - sdf));
          if (cov <= 0) continue;

          const t = py / size;
          let r = bgTop[0] + (bgBot[0] - bgTop[0]) * t;
          let g = bgTop[1] + (bgBot[1] - bgTop[1]) * t;
          let b = bgTop[2] + (bgBot[2] - bgTop[2]) * t;

          // Soft radial blue highlight top-left
          const glowD = Math.hypot(px - size * 0.25, py - size * 0.2) / size;
          const glow = Math.max(0, 1 - glowD * 1.6) * 0.28;
          r += 59 * glow; g += 130 * glow; b += 246 * glow;

          // Subtle inner border ring
          const ringAlpha = Math.abs(sdf + size * 0.035) < size * 0.012 ? 0.25 : 0;
          if (ringAlpha > 0) { r += 60 * ringAlpha; g += 90 * ringAlpha; b += 140 * ringAlpha; }

          // "A" glyph
          const dA = Math.min(
            distToSegment(px, py, cx, apexY, cx - halfSpan, footY),
            distToSegment(px, py, cx, apexY, cx + halfSpan, footY),
            distToSegment(px, py, cx - halfSpan * 0.52, barY, cx + halfSpan * 0.52, barY)
          );
          const aAlpha = Math.max(0, Math.min(1, stroke - dA + 0.45));
          if (aAlpha > 0) {
            r = r * (1 - aAlpha) + glyph[0] * aAlpha;
            g = g * (1 - aAlpha) + glyph[1] * aAlpha;
            b = b * (1 - aAlpha) + glyph[2] * aAlpha;
          }

          // Status badge overlay with dark separator outline
          if (theme.badge) {
            if (theme.badge === 'green-dot' || theme.badge === 'grey-dot') {
              const bd = Math.hypot(px - bCx, py - bCy);
              const outline = Math.max(0, Math.min(1, (bR + size * 0.045 - bd)));
              const fill = Math.max(0, Math.min(1, (bR - bd) + 0.5));
              if (outline > 0) { r = r * (1 - outline) + 9 * outline; g = g * (1 - outline) + 14 * outline; b = b * (1 - outline) + 26 * outline; }
              if (fill > 0) {
                r = r * (1 - fill) + badgeColor[0] * fill;
                g = g * (1 - fill) + badgeColor[1] * fill;
                b = b * (1 - fill) + badgeColor[2] * fill;
              }
            } else if (theme.badge === 'warn-triangle') {
              // Triangle vertices
              const tx = bCx, ty1 = bCy - bR * 1.25, txL = bCx - bR * 1.2, tyB = bCy + bR * 0.95, txR = bCx + bR * 1.2;
              const outline = pointInTriangle(px, py, tx, ty1 - size * 0.04, txL - size * 0.04, tyB + size * 0.03, txR + size * 0.04, tyB + size * 0.03);
              const inside = pointInTriangle(px, py, tx, ty1, txL, tyB, txR, tyB);
              if (outline && !inside) { r = 12; g = 14; b = 24; }
              if (inside) {
                r = badgeColor[0]; g = badgeColor[1]; b = badgeColor[2];
                // Exclamation mark bar and dot inside triangle
                const onBar = Math.abs(px - tx) < size * 0.025 && py > bCy - bR * 0.42 && py < bCy + bR * 0.28;
                const onDot = Math.hypot(px - tx, py - (bCy + bR * 0.58)) < size * 0.034;
                if (onBar || onDot) { r = 69; g = 26; b = 3; }
              }
            }
          }

          outR += r * cov; outG += g * cov; outB += b * cov; outA += 255 * cov;
        }
      }
      const n = SS * SS;
      const idx = (y * size + x) * 4;
      rgba[idx] = Math.round(outR / n);
      rgba[idx + 1] = Math.round(outG / n);
      rgba[idx + 2] = Math.round(outB / n);
      rgba[idx + 3] = Math.round(outA / n);
    }
  }
  return encodePNG(size, size, rgba);
}

for (const [name, theme] of Object.entries(THEMES)) {
  const dir = name === 'brand' ? ICONS_DIR : path.join(ICONS_DIR, name);
  fs.mkdirSync(dir, { recursive: true });
  for (const size of [16, 48, 128]) {
    const fileName = name === 'brand' ? `icon${size}.png` : `icon${size}.png`;
    fs.writeFileSync(path.join(dir, fileName), drawIcon(size, theme));
  }
  console.log(`Generated ${name} icons in ${path.relative(path.resolve(__dirname, '..'), dir)}`);
}
