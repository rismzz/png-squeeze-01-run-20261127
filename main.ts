// png-squeeze-01 entry: lossless PNG re-encoder.
// Pipeline: decode the stored RGBA PNG, reduce the colour type (palette / grey /
// grey+alpha / RGB / RGBA, with a tRNS key when one transparent value fits), pick a
// per-row filter by the minimum-sum heuristic, and deflate with zlib level 9.
// Only node built-ins; fully deterministic; no clock, no network.
import { deflateSync, inflateSync } from 'node:zlib';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const W = 1280;
const H = 720;

// ---- CRC-32 (PNG) ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
function crc32(bytes, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function pngOf(chunks) {
  let size = 8;
  for (const [, d] of chunks) size += 12 + d.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  let at = 8;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    for (let i = 0; i < 4; i++) out[at + 4 + i] = type.charCodeAt(i);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}
function ihdrOf(width, height, colourType) {
  const d = new Uint8Array(13);
  new DataView(d.buffer).setUint32(0, width);
  new DataView(d.buffer).setUint32(4, height);
  d[8] = 8;
  d[9] = colourType;
  return d;
}

// ---- PNG decoder (to RGBA) ----
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
function decodePng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let header = null;
  let palette = null;
  let trns = null;
  const idat = [];
  while (at < bytes.length) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      header = { width: view.getUint32(at - len - 4 + 0), height: 0, colourType: data[9] };
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      header.width = dv.getUint32(0);
      header.height = dv.getUint32(4);
    } else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  const { width, height, colourType } = header;
  const bpp = CHANNELS[colourType];
  const stride = width * bpp;
  const raw = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat));
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    if (ft === 0) samples.set(raw.subarray(src, src + stride), o);
    else if (ft === 1) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    } else if (ft === 2) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    } else if (ft === 3) {
      for (let i = 0; i < stride; i++) {
        samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
      }
    } else {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? samples[o + i - bpp] : 0;
        const b = y > 0 ? samples[p + i] : 0;
        const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
        samples[o + i] = raw[src + i] + paeth(a, b, c);
      }
    }
  }
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (colourType === 6) rgba.set(samples);
  else if (colourType === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s + 1];
      rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (colourType === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = rgba[d + 1] = rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = rgba[d + 1] = rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = palette.length / 3;
    const lut = new Uint8Array(entries * 4);
    for (let e = 0; e < entries; e++) {
      lut[e * 4] = palette[e * 3];
      lut[e * 4 + 1] = palette[e * 3 + 1];
      lut[e * 4 + 2] = palette[e * 3 + 2];
      lut[e * 4 + 3] = trns !== null && e < trns.length ? trns[e] : 255;
    }
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i];
      rgba[d] = lut[e * 4];
      rgba[d + 1] = lut[e * 4 + 1];
      rgba[d + 2] = lut[e * 4 + 2];
      rgba[d + 3] = lut[e * 4 + 3];
    }
  }
  return { width, height, rgba };
}

// ---- Analysis ----
function analyse(rgba) {
  const n = rgba.length >>> 2;
  let opaque = true;
  let grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = ((rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3]) >>> 0;
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  const colours = many
    ? null
    : [...counts.keys()].map((c) => ({
        r: (c >>> 24) & 255,
        g: (c >>> 16) & 255,
        b: (c >>> 8) & 255,
        a: c & 255,
        word: c,
        count: counts.get(c),
      }));
  return { opaque, grey, colours };
}

function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 3];
    } else {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

function paletteForm(rgba, colours, order) {
  const lum = (c) => 299 * c.r + 587 * c.g + 114 * c.b;
  const entries = [...colours].sort((x, y) => {
    const ta = x.a === 255 ? 1 : 0;
    const tb = y.a === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.a !== y.a) return x.a - y.a;
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    return y.count - x.count || x.word - y.word;
  });
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.r;
    plte[i * 3 + 1] = c.g;
    plte[i * 3 + 2] = c.b;
    if (c.a !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.a);
  const n = rgba.length >>> 2;
  const indices = new Uint8Array(n);
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    indices[i] = index.get(((rgba[d] << 24) | (rgba[d + 1] << 16) | (rgba[d + 2] << 8) | rgba[d + 3]) >>> 0);
  }
  return { plte, trns, indices };
}

// ---- Filtering ----
// The fewest-distinct-pairs heuristic's cost: distinct pairs of neighbouring bytes.
function pairsOf(row, seen, stamp) {
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) {
      seen[pair] = stamp;
      n++;
    }
  }
  return n;
}
function filterRow(type, cur, prev, bpp, out) {
  const n = cur.length;
  if (type === 0) {
    out.set(cur);
    return;
  }
  if (type === 1) {
    for (let i = 0; i < n; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
  } else if (type === 2) {
    if (prev === null) out.set(cur);
    else for (let i = 0; i < n; i++) out[i] = cur[i] - prev[i];
  } else if (type === 3) {
    for (let i = 0; i < n; i++) {
      out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >> 1);
    }
  } else {
    for (let i = 0; i < n; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev === null ? 0 : prev[i];
      const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      out[i] = cur[i] - paeth(a, b, c);
    }
  }
}
function signedSum(row) {
  let s = 0;
  for (let i = 0; i < row.length; i++) {
    const v = row[i];
    s += v < 128 ? v : 256 - v;
  }
  return s;
}
// One pass over the rows computing all five filtered rows, then building one raw
// buffer per filter `choice`: a fixed type 0..4, 'minsum' (least signed sum per
// row), 'pairs' (fewest distinct byte pairs per row) or 'brute' (each row's filter
// chosen by its real deflate size at level 4 after the previous 32 KiB, as the
// scale compressor does). Returns the raw buffers in the same order as choices.
const BRUTE_CONTEXT = 32768;
function filterCandidates(samples, width, height, bpp, choices) {
  const stride = width * bpp;
  const n = choices.length;
  const raws = choices.map(() => new Uint8Array(height * (stride + 1)));
  const trial = Array.from({ length: 5 }, () => new Uint8Array(stride));
  const trialRow = new Uint8Array(stride + 1);
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    for (let t = 0; t < 5; t++) filterRow(t, cur, prev, bpp, trial[t]);
    let minT = 0;
    let minS = Infinity;
    let pairsT = 0;
    let pairsN = Infinity;
    for (let t = 0; t < 5; t++) {
      const s = signedSum(trial[t]);
      if (s < minS) {
        minS = s;
        minT = t;
      }
      const p = pairsOf(trial[t], seen, ++stamp);
      if (p < pairsN) {
        pairsN = p;
        pairsT = t;
      }
    }
    for (let c = 0; c < n; c++) {
      const ch = choices[c];
      const raw = raws[c];
      if (typeof ch === 'number') {
        raw[at] = ch;
        raw.set(trial[ch], at + 1);
      } else if (ch === 'minsum') {
        raw[at] = minT;
        raw.set(trial[minT], at + 1);
      } else if (ch === 'pairs') {
        raw[at] = pairsT;
        raw.set(trial[pairsT], at + 1);
      } else {
        // brute: real deflate cost of each trial row after the previous 32 KiB.
        const before = raw.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
        const opts = before.length === 0 ? { level: 4, memLevel: 9 } : { level: 4, memLevel: 9, dictionary: before };
        let bt = 0;
        let bl = Infinity;
        for (let t = 0; t < 5; t++) {
          trialRow[0] = t;
          trialRow.set(trial[t], 1);
          const len = deflateSync(trialRow, opts).length;
          if (len < bl) {
            bl = len;
            bt = t;
          }
        }
        raw[at] = bt;
        raw.set(trial[bt], at + 1);
      }
    }
  }
  return raws;
}

// ---- Custom deflate (zopfli-style optimal parsing, deterministic) ----
// LZ77 by hash chains (with the match inherited from the previous position),
// shortest-path parsing over length-code boundaries, length-limited dynamic
// Huffman (plain Huffman, clamp to 15, Kraft repair), block-split at 64 KiB,
// dynamic block or fixed-Huffman block whichever is smaller per block.
const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const LEN_MAX = [3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 22, 26, 30, 34, 42, 50, 58, 66, 82, 98, 114, 130, 162, 194, 226, 257, 258];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const LEN_CODE_OF = new Uint8Array(259);
const DIST_CODE_OF = new Uint8Array(32769);
for (let c = 0; c < 29; c++) for (let l = LEN_BASE[c]; l <= LEN_MAX[c]; l++) LEN_CODE_OF[l] = c;
for (let c = 0; c < 30; c++) for (let d = DIST_BASE[c]; d <= DIST_BASE[c] + (1 << DIST_EXTRA[c]) - 1; d++) DIST_CODE_OF[d] = c;
// Length options per longest-match length: the longest length of each length code.
const LEN_OPTIONS = [];
for (let bl = 0; bl <= 258; bl++) {
  const opts = [];
  for (let c = 0; c < 29; c++) {
    const l = Math.min(LEN_MAX[c], bl);
    if (l >= 3 && (opts.length === 0 || opts[opts.length - 1] !== l)) opts.push(l);
  }
  LEN_OPTIONS.push(opts);
}
const FIXED_LIT_LEN = new Uint8Array(288);
for (let s = 0; s < 288; s++) FIXED_LIT_LEN[s] = s < 144 ? 8 : s < 256 ? 9 : s < 280 ? 7 : 8;
const FIXED_DIST_LEN = new Uint8Array(30).fill(5);
const totalLitCost = (litLen) => {
  const c = new Float64Array(288);
  for (let s = 0; s < 288; s++) c[s] = litLen[s] + (s >= 257 ? LEN_EXTRA[s - 257] : 0);
  return c;
};
const totalDistCost = (distLen) => {
  const c = new Float64Array(30);
  for (let d = 0; d < 30; d++) c[d] = distLen[d] + DIST_EXTRA[d];
  return c;
};
const FIXED_LIT_COST = totalLitCost(FIXED_LIT_LEN);
const FIXED_DIST_COST = totalDistCost(FIXED_DIST_LEN);

// Plain Huffman code lengths from frequencies, limited to maxLen bits: build the
// tree by repeated smallest-pair merging (n <= 288), clamp, then repair the Kraft
// sum by lengthening the least frequent code that still fits.
function huffmanLengths(freq, maxLen) {
  const n = freq.length;
  const lengths = new Uint8Array(n);
  const syms = [];
  for (let s = 0; s < n; s++) if (freq[s] > 0) syms.push(s);
  if (syms.length === 0) return lengths;
  if (syms.length === 1) {
    lengths[syms[0]] = 1;
    return lengths;
  }
  const m = syms.length;
  const f = new Float64Array(2 * m);
  const left = new Int32Array(2 * m).fill(-1);
  const right = new Int32Array(2 * m).fill(-1);
  const alive = new Uint8Array(2 * m);
  for (let i = 0; i < m; i++) {
    f[i] = freq[syms[i]];
    alive[i] = 1;
  }
  let next = m;
  for (let merge = 0; merge < m - 1; merge++) {
    let a = -1;
    let b = -1;
    for (let i = 0; i < next; i++) {
      if (!alive[i]) continue;
      if (a < 0 || f[i] < f[a] || (f[i] === f[a] && i < a)) {
        b = a;
        a = i;
      } else if (b < 0 || f[i] < f[b] || (f[i] === f[b] && i < b)) b = i;
    }
    alive[a] = 0;
    alive[b] = 0;
    f[next] = f[a] + f[b];
    left[next] = a;
    right[next] = b;
    alive[next] = 1;
    next++;
  }
  const stack = [[next - 1, 0]];
  while (stack.length > 0) {
    const [node, d] = stack.pop();
    if (node < m) lengths[syms[node]] = d;
    else {
      stack.push([left[node], d + 1]);
      stack.push([right[node], d + 1]);
    }
  }
  for (let s = 0; s < n; s++) if (lengths[s] > maxLen) lengths[s] = maxLen;
  let kraft = 0;
  for (let s = 0; s < n; s++) if (lengths[s] > 0) kraft += 2 ** -lengths[s];
  while (kraft > 1) {
    let bestS = -1;
    let bestF = Infinity;
    for (const s of syms) {
      if (lengths[s] < maxLen && freq[s] < bestF) {
        bestF = freq[s];
        bestS = s;
      }
    }
    if (bestS < 0) break;
    kraft -= 2 ** (-lengths[bestS] - 1);
    lengths[bestS]++;
  }
  return lengths;
}

function canonicalCodes(lengths) {
  let maxLen = 0;
  for (const l of lengths) if (l > maxLen) maxLen = l;
  const blCount = new Array(maxLen + 1).fill(0);
  for (const l of lengths) if (l > 0) blCount[l]++;
  const nextCode = new Array(maxLen + 1).fill(0);
  let code = 0;
  for (let bits = 1; bits <= maxLen; bits++) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  const codes = new Uint16Array(lengths.length);
  for (let s = 0; s < lengths.length; s++) {
    const l = lengths[s];
    if (l > 0) codes[s] = nextCode[l]++;
  }
  return codes;
}

class BitWriter {
  constructor() {
    this.bytes = [];
    this.bitbuf = 0;
    this.bitcnt = 0;
  }
  bits(value, len) {
    if (len === 0) return;
    this.bitbuf |= (value & ((1 << len) - 1)) << this.bitcnt;
    this.bitcnt += len;
    while (this.bitcnt >= 8) {
      this.bytes.push(this.bitbuf & 0xff);
      this.bitbuf >>>= 8;
      this.bitcnt -= 8;
    }
  }
  code(code, len) {
    let rev = 0;
    for (let i = 0; i < len; i++) {
      rev = (rev << 1) | (code & 1);
      code >>>= 1;
    }
    this.bits(rev, len);
  }
  finish() {
    if (this.bitcnt > 0) {
      this.bytes.push(this.bitbuf & 0xff);
      this.bitbuf = 0;
      this.bitcnt = 0;
    }
    return Uint8Array.from(this.bytes);
  }
}

function adler32(data) {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; ) {
    const end = Math.min(data.length, i + 5552);
    for (; i < end; i++) {
      a += data[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// Longest match (length, distance) at every position: hash chains over the
// previous 32 KiB, seeded by the match the previous position inherited.
function findMatches(data, bestLen, bestDist) {
  const n = data.length;
  const head = new Int32Array(32768).fill(-1);
  const prev = new Int32Array(n).fill(-1);
  const MAX_CHAIN = 512;
  const NICE = 64;
  const GOOD = 16;
  let prevLen = 0;
  let prevDist = 0;
  for (let i = 0; i < n; i++) {
    let bl = 0;
    let bd = 0;
    if (prevLen >= 2) {
      bl = prevLen - 1;
      bd = prevDist;
      if (bl > 258) bl = 258;
      const maxLen = n - i;
      if (bl > maxLen) bl = maxLen;
    }
    if (i + 2 < n) {
      const h = ((data[i] << 10) ^ (data[i + 1] << 5) ^ data[i + 2]) & 32767;
      prev[i] = head[h];
      head[h] = i;
      if (bl < 258) {
        const maxLen = Math.min(258, n - i);
        if (bl < maxLen) {
          const maxChain = bl >= GOOD ? MAX_CHAIN >> 2 : MAX_CHAIN;
          let cand = prev[i];
          let chain = 0;
          while (cand >= 0 && i - cand <= 32768 && chain < maxChain) {
            chain++;
            if (data[cand + bl] === data[i + bl]) {
              let l = 0;
              while (l < maxLen && data[cand + l] === data[i + l]) l++;
              if (l > bl) {
                bl = l;
                bd = i - cand;
                if (l >= NICE) break;
              }
            }
            cand = prev[cand];
          }
        }
      }
    }
    bestLen[i] = bl;
    bestDist[i] = bd;
    prevLen = bl;
    prevDist = bd;
  }
}

const BLOCK = 262144;
const dpCost = new Float64Array(BLOCK + 1);
const dpFrom = new Int32Array(BLOCK + 1);
const dpLen = new Int16Array(BLOCK + 1);
const dpDist = new Int32Array(BLOCK + 1);

// Shortest-path parse of data[start, end): literal cost litCost[byte], match cost
// litCost[257 + length code] + distCost[distance code]. Returns token arrays.
function parseBlock(data, start, end, bestLen, bestDist, litCost, distCost) {
  const len = end - start;
  dpCost.fill(Infinity, 0, len + 1);
  dpCost[0] = 0;
  for (let i = 0; i < len; i++) {
    const c = dpCost[i];
    if (c === Infinity) continue;
    const lc = litCost[data[start + i]];
    if (c + lc < dpCost[i + 1]) {
      dpCost[i + 1] = c + lc;
      dpFrom[i + 1] = i;
      dpLen[i + 1] = 0;
    }
    const bl = bestLen[start + i];
    if (bl >= 3) {
      const dc = distCost[DIST_CODE_OF[bestDist[start + i]]];
      const opts = LEN_OPTIONS[bl];
      for (let o = 0; o < opts.length; o++) {
        const L = opts[o];
        const nc = c + litCost[257 + LEN_CODE_OF[L]] + dc;
        if (nc < dpCost[i + L]) {
          dpCost[i + L] = nc;
          dpFrom[i + L] = i;
          dpLen[i + L] = L;
          dpDist[i + L] = bestDist[start + i];
        }
      }
    }
  }
  let count = 0;
  for (let j = len; j > 0; j = dpFrom[j]) count++;
  const tsym = new Int32Array(count);
  const tdist = new Int32Array(count);
  const tlen = new Int32Array(count);
  let k = count;
  for (let j = len; j > 0; ) {
    const i = dpFrom[j];
    const L = dpLen[j];
    k--;
    if (L === 0) {
      tsym[k] = data[start + j - 1];
      tdist[k] = 0;
      tlen[k] = 0;
    } else {
      tsym[k] = 257 + LEN_CODE_OF[L];
      tdist[k] = dpDist[j];
      tlen[k] = L;
    }
    j = i;
  }
  return { tsym, tdist, tlen, count };
}

function tokenFreqs(tokens) {
  const litFreq = new Int32Array(288);
  const distFreq = new Int32Array(30);
  for (let k = 0; k < tokens.count; k++) {
    const s = tokens.tsym[k];
    litFreq[s]++;
    if (s >= 257) distFreq[DIST_CODE_OF[tokens.tdist[k]]]++;
  }
  litFreq[256]++;
  return { litFreq, distFreq };
}

const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const CL_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 3, 7];

// RLE of the lit/len + distance code lengths for a dynamic block header.
function rleLengths(litLen, distLen, hlitCount, hdistCount) {
  const seqSym = [];
  const seqExtra = [];
  const clFreq = new Int32Array(19);
  const push = (sym, extra) => {
    seqSym.push(sym);
    seqExtra.push(extra);
    clFreq[sym]++;
  };
  let prev = -1;
  let run = 0;
  const flush = () => {
    if (run === 0) return;
    if (prev === 0) {
      let z = run;
      while (z >= 11) {
        const c = Math.min(z, 138);
        push(18, c - 11);
        z -= c;
      }
      if (z >= 3) {
        push(17, z - 3);
        z = 0;
      }
      while (z > 0) {
        push(0, 0);
        z--;
      }
    } else {
      push(prev, 0);
      let r = run - 1;
      while (r >= 3) {
        const c = Math.min(r, 6);
        push(16, c - 3);
        r -= c;
      }
      while (r > 0) {
        push(prev, 0);
        r--;
      }
    }
    run = 0;
  };
  const feed = (v) => {
    if (v === prev) run++;
    else {
      flush();
      prev = v;
      run = 1;
    }
  };
  for (let i = 0; i < hlitCount; i++) feed(litLen[i]);
  for (let i = 0; i < hdistCount; i++) feed(distLen[i]);
  flush();
  return { seqSym, seqExtra, clFreq };
}

function writeTokens(bw, tokens, litCode, litLen, distCode, distLen) {
  for (let k = 0; k < tokens.count; k++) {
    const s = tokens.tsym[k];
    bw.code(litCode[s], litLen[s]);
    if (s >= 257) {
      const lc = s - 257;
      bw.bits(tokens.tlen[k] - LEN_BASE[lc], LEN_EXTRA[lc]);
      const d = tokens.tdist[k];
      const dc = DIST_CODE_OF[d];
      bw.code(distCode[dc], distLen[dc]);
      bw.bits(d - DIST_BASE[dc], DIST_EXTRA[dc]);
    }
  }
  bw.code(litCode[256], litLen[256]);
}

function writeDynamicBlock(bw, tokens, litLen, distLen, isLast) {
  let hlitCount = 257;
  for (let s = 287; s >= 257; s--) if (litLen[s] > 0) { hlitCount = s + 1; break; }
  let hdistCount = 1;
  for (let s = 29; s >= 1; s--) if (distLen[s] > 0) { hdistCount = s + 1; break; }
  const { seqSym, seqExtra, clFreq } = rleLengths(litLen, distLen, hlitCount, hdistCount);
  const clLen = huffmanLengths(clFreq, 7);
  const clCode = canonicalCodes(clLen);
  const litCode = canonicalCodes(litLen);
  const distCode = canonicalCodes(distLen);
  let hclen = 19;
  while (hclen > 4 && clLen[CL_ORDER[hclen - 1]] === 0) hclen--;
  bw.bits(isLast ? 1 : 0, 1);
  bw.bits(2, 2);
  bw.bits(hlitCount - 257, 5);
  bw.bits(hdistCount - 1, 5);
  bw.bits(hclen - 4, 4);
  for (let i = 0; i < hclen; i++) bw.bits(clLen[CL_ORDER[i]], 3);
  for (let i = 0; i < seqSym.length; i++) {
    const sym = seqSym[i];
    bw.code(clCode[sym], clLen[sym]);
    bw.bits(seqExtra[i], CL_EXTRA[sym]);
  }
  writeTokens(bw, tokens, litCode, litLen, distCode, distLen);
}

function writeFixedBlock(bw, tokens, isLast) {
  const litCode = canonicalCodes(FIXED_LIT_LEN);
  const distCode = canonicalCodes(FIXED_DIST_LEN);
  bw.bits(isLast ? 1 : 0, 1);
  bw.bits(1, 2);
  writeTokens(bw, tokens, litCode, FIXED_LIT_LEN, distCode, FIXED_DIST_LEN);
}

// Bit size of a block's tokens (including the end symbol) under given tables.
function tokenBits(tokens, litLen, distLen) {
  let bits = litLen[256];
  for (let k = 0; k < tokens.count; k++) {
    const s = tokens.tsym[k];
    bits += litLen[s];
    if (s >= 257) {
      bits += LEN_EXTRA[s - 257] + distLen[DIST_CODE_OF[tokens.tdist[k]]] + DIST_EXTRA[DIST_CODE_OF[tokens.tdist[k]]];
    }
  }
  return bits;
}

function encodeBlock(data, start, end, bestLen, bestDist, bw, isLast) {
  let tokens = parseBlock(data, start, end, bestLen, bestDist, FIXED_LIT_COST, FIXED_DIST_COST);
  let litLen;
  let distLen;
  for (let iter = 0; iter < 2; iter++) {
    const { litFreq, distFreq } = tokenFreqs(tokens);
    if (distFreq.every((v) => v === 0)) distFreq[0] = 1;
    litLen = huffmanLengths(litFreq, 15);
    distLen = huffmanLengths(distFreq, 15);
    tokens = parseBlock(data, start, end, bestLen, bestDist, totalLitCost(litLen), totalDistCost(distLen));
  }
  const { litFreq, distFreq } = tokenFreqs(tokens);
  if (distFreq.every((v) => v === 0)) distFreq[0] = 1;
  litLen = huffmanLengths(litFreq, 15);
  distLen = huffmanLengths(distFreq, 15);
  // Dynamic vs fixed: estimate both bit sizes, write the smaller.
  let hlitCount = 257;
  for (let s = 287; s >= 257; s--) if (litLen[s] > 0) { hlitCount = s + 1; break; }
  let hdistCount = 1;
  for (let s = 29; s >= 1; s--) if (distLen[s] > 0) { hdistCount = s + 1; break; }
  const { seqSym, seqExtra, clFreq } = rleLengths(litLen, distLen, hlitCount, hdistCount);
  const clLen = huffmanLengths(clFreq, 7);
  let hclen = 19;
  while (hclen > 4 && clLen[CL_ORDER[hclen - 1]] === 0) hclen--;
  let dynBits = 3 + 5 + 5 + 4 + 3 * hclen + tokenBits(tokens, litLen, distLen);
  for (let i = 0; i < seqSym.length; i++) dynBits += clLen[seqSym[i]] + CL_EXTRA[seqSym[i]];
  const fixBits = 3 + tokenBits(tokens, FIXED_LIT_LEN, FIXED_DIST_LEN);
  if (dynBits <= fixBits) writeDynamicBlock(bw, tokens, litLen, distLen, isLast);
  else writeFixedBlock(bw, tokens, isLast);
}

// A zlib stream of `data` from the custom deflate.
function deflateCustom(data) {
  const n = data.length;
  const bestLen = new Int16Array(n);
  const bestDist = new Int32Array(n);
  findMatches(data, bestLen, bestDist);
  const bw = new BitWriter();
  const nBlocks = Math.max(1, Math.ceil(n / BLOCK));
  for (let b = 0; b < nBlocks; b++) {
    const start = b * BLOCK;
    const end = Math.min(n, start + BLOCK);
    encodeBlock(data, start, end, bestLen, bestDist, bw, b === nBlocks - 1);
  }
  const raw = bw.finish();
  const out = new Uint8Array(raw.length + 6);
  out[0] = 0x78;
  out[1] = 0x9c;
  out.set(raw, 2);
  new DataView(out.buffer).setUint32(raw.length + 2, adler32(data));
  return out;
}

// ---- Forms and screening ----
function formsOf(rgba) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    for (const order of ['count', 'luminance']) {
      const p = paletteForm(rgba, colours, order);
      forms.push({ colourType: 3, bpp: 1, samples: p.indices, plte: p.plte, trns: p.trns, filters: order === 'count' ? [0, 'minsum'] : [0, 'minsum', 'brute'] });
    }
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct;
  let trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns, filters: [0, 1, 2, 3, 4, 'minsum', 'pairs', 'brute'] });
  return forms;
}

const chunkBytes = (form) => (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);

function encodeOne(rgba, width, height) {
  let best = null;
  for (const form of formsOf(rgba)) {
    const raws = filterCandidates(form.samples, width, height, form.bpp, form.filters);
    for (const data of raws) {
      // Screen at level 6 (fast, ranks like level 9); the winner is re-compressed at 9.
      const zlib = deflateSync(data, { level: 6, memLevel: 8 });
      const bytes = zlib.length + chunkBytes(form);
      if (best === null || bytes < best.bytes) best = { form, data, bytes };
    }
  }
  // Final compression of the winning filtered data: zlib level 9 (default and
  // filtered strategies) against the custom optimal-parsing deflate; keep the
  // smaller stream, measured, never by the clock.
  let zlib = deflateSync(best.data, { level: 9, memLevel: 9 });
  const alt = deflateSync(best.data, { level: 9, memLevel: 9, strategy: 1 });
  if (alt.length < zlib.length) zlib = alt;
  const custom = deflateCustom(best.data);
  if (custom.length < zlib.length) zlib = custom;
  const chunks = [['IHDR', ihdrOf(width, height, best.form.colourType)]];
  if (best.form.plte !== null) chunks.push(['PLTE', best.form.plte]);
  if (best.form.trns !== null) chunks.push(['tRNS', best.form.trns]);
  chunks.push(['IDAT', new Uint8Array(zlib)]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}

for (const id of readdirSync(I).sort()) {
  const image = decodePng(new Uint8Array(readFileSync(join(I, id, 'image.png'))));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), encodeOne(image.rgba, image.width, image.height));
}
