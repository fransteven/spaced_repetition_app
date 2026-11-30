#!/usr/bin/env node
/**
 * Generates public/textures/print-paper-grain.png — a deterministic, toroidally
 * seamless 256×256 RGBA matte book-paper grain tile (paper tooth, soft pulp
 * clouding, and fine cellulose micro-fibers) with zero external dependencies.
 *
 * Designed to composite over the Print theme base (#ebe4d6) via
 * `background-image: url("/textures/print-paper-grain.png"); background-size: 180px 180px;`.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZE = 256;
const OUT_PATH = path.join(process.cwd(), 'public', 'textures', 'print-paper-grain.png');

// Deterministic PRNG (Mulberry32) so re-running produces byte-identical output.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothstep(t) {
  return t * t * (3 - 2 * t);
}

/** Builds a periodic [0..1] grid of size `cells × cells` sampled toroidally at [0..SIZE). */
function makePeriodicNoise(cells, rand) {
  const grid = new Float32Array(cells * cells);
  for (let i = 0; i < grid.length; i += 1) grid[i] = rand();

  return (x, y) => {
    const gx = (x / SIZE) * cells;
    const gy = (y / SIZE) * cells;
    const x0 = Math.floor(gx) % cells;
    const y0 = Math.floor(gy) % cells;
    const x1 = (x0 + 1) % cells;
    const y1 = (y0 + 1) % cells;
    const fx = smoothstep(gx - Math.floor(gx));
    const fy = smoothstep(gy - Math.floor(gy));

    const v00 = grid[y0 * cells + x0];
    const v10 = grid[y0 * cells + x1];
    const v01 = grid[y1 * cells + x0];
    const v11 = grid[y1 * cells + x1];

    const top = v00 + (v10 - v00) * fx;
    const bot = v01 + (v11 - v01) * fx;
    return top + (bot - top) * fy;
  };
}

function generatePixels() {
  const rand = mulberry32(0x4e435052); // "NCPR" — NeuroCards Print

  // Multi-octave periodic fields (all wrap cleanly at SIZE = 256).
  // Keep low-frequency clouding minimal so tiling is completely imperceptible,
  // and emphasize fine, uniform matte book-paper tooth like uncoated novel stock.
  const pulpLow = makePeriodicNoise(6, rand);
  const pulpMid = makePeriodicNoise(16, rand);
  const toothMedium = makePeriodicNoise(64, rand);
  const toothFine = makePeriodicNoise(128, rand);

  // Height map for fine matte paper tooth + grazing directional micro-relief.
  const height = new Float32Array(SIZE * SIZE);
  const fineTooth = new Float32Array(SIZE * SIZE);
  const speckle = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const idx = y * SIZE + x;
      const h =
        pulpLow(x, y) * 0.08 +
        pulpMid(x, y) * 0.12 +
        toothMedium(x, y) * 0.36 +
        toothFine(x, y) * 0.44;
      height[idx] = h;
      fineTooth[idx] = toothMedium(x, y) * 0.42 + toothFine(x, y) * 0.58;
      // Fine Gaussian-like pixel grain (average of 3 uniforms, centered at 0).
      speckle[idx] = (rand() + rand() + rand()) / 3 - 0.5;
    }
  }

  // Normalize height around 0 so the average paper base tint stays true to #ebe4d6.
  let mean = 0;
  for (let i = 0; i < height.length; i += 1) mean += height[i];
  mean /= height.length;

  // Separate signed light/dark field in [-1, 1] before adding cellulose fibers.
  const tone = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y += 1) {
    const yPrev = (y - 1 + SIZE) % SIZE;
    for (let x = 0; x < SIZE; x += 1) {
      const xPrev = (x - 1 + SIZE) % SIZE;
      const idx = y * SIZE + x;
      const centered = height[idx] - mean;
      // Subtle 45-degree grazing micro-relief on the fine paper tooth (delicate matte bookstock).
      const emboss = (fineTooth[idx] - fineTooth[yPrev * SIZE + xPrev]) * 1.05;
      tone[idx] = centered * 0.48 + emboss * 0.78 + speckle[idx] * 0.85;
    }
  }

  // Sprinkle subtle toroidally-wrapped cellulose micro-fibers (warm dark + soft ivory).
  const FIBER_COUNT = 240;
  for (let f = 0; f < FIBER_COUNT; f += 1) {
    let fx = rand() * SIZE;
    let fy = rand() * SIZE;
    let angle = rand() * Math.PI * 2;
    const steps = 3 + Math.floor(rand() * 6);
    const curve = (rand() - 0.5) * 0.25;
    const isLight = rand() > 0.58;
    const strength = (isLight ? 1 : -1) * (0.028 + rand() * 0.04);

    for (let s = 0; s < steps; s += 1) {
      const ix = ((Math.floor(fx) % SIZE) + SIZE) % SIZE;
      const iy = ((Math.floor(fy) % SIZE) + SIZE) % SIZE;
      tone[iy * SIZE + ix] += strength;
      fx += Math.cos(angle) * 0.85;
      fy += Math.sin(angle) * 0.85;
      angle += curve;
    }
  }

  // Subtle natural pulp mineral flecks (sparse, like real uncoated trade paperback stock).
  const SPECK_COUNT = 48;
  for (let s = 0; s < SPECK_COUNT; s += 1) {
    const sx = Math.floor(rand() * SIZE);
    const sy = Math.floor(rand() * SIZE);
    tone[sy * SIZE + sx] -= 0.095 + rand() * 0.075;
  }

  // Encode as RGBA overlay: negative tone = warm umber paper shadow, positive = soft ivory highlight.
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  for (let i = 0; i < SIZE * SIZE; i += 1) {
    const v = tone[i];
    const off = i * 4;
    if (v < 0) {
      rgba[off] = 66;
      rgba[off + 1] = 55;
      rgba[off + 2] = 40;
      rgba[off + 3] = Math.min(255, Math.round(Math.min(1, -v * 0.20) * 255));
    } else {
      rgba[off] = 255;
      rgba[off + 1] = 252;
      rgba[off + 2] = 245;
      rgba[off + 3] = Math.min(255, Math.round(Math.min(1, v * 0.18) * 255));
    }
  }

  return rgba;
}

// ── Minimal PNG encoder (RGBA, 8-bit, filter type 1 Sub for good compression) ─

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // None filter
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const png = encodePng(SIZE, SIZE, generatePixels());
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, png);
console.log(`Generated ${OUT_PATH} (${png.length} bytes)`);
