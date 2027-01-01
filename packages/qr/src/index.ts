/**
 * Zero-dependency ISO/IEC 18004 QR code encoder.
 *
 * Strictly separated from `@heartdapp/qr/decode` so importing `@heartdapp/qr`
 * never bundles camera frame decoding logic.
 *
 * Adapted from `qr` by Paul Miller (https://paulmillr.com), MIT License.
 */
import {
  ALPHANUMERIC,
  alignmentPatterns,
  asVersion,
  BYTES,
  ECC_BLOCKS,
  ECC_LEVELS,
  type ErrorCorrection,
  formatBits,
  type Mask,
  maskBits,
  popcnt,
  rsCached,
  type Size,
  type Version,
  versionBits,
  WORDS_PER_BLOCK,
} from "./shared.js";

export type { ErrorCorrection, Mask, Size, Version };

/** Short error-correction level codes (compatible with `uqr`). */
export type EccLevel = "L" | "M" | "Q" | "H";

/** QR payload encoding mode. */
export type EncodingType = "numeric" | "alphanumeric" | "byte";

/** Supported output formats for {@link encodeQR}. */
export type Output = "raw" | "ascii" | "svg";

/** Options for {@link encode}. */
export interface EncodeOptions {
  /** Error correction level. Defaults to `"L"`. */
  ecc?: EccLevel;
  /** Quiet-zone width in modules. Defaults to `1`. `0` omits the quiet zone. */
  border?: number;
  /** Minimum QR version (1..40). Defaults to `1`. */
  minVersion?: number;
  /** Maximum QR version (1..40). Defaults to `40`. */
  maxVersion?: number;
  /** Explicit mask pattern (0..7), or `-1` / `undefined` for automatic selection. */
  mask?: number;
  /** Invert light and dark modules (including the border). Defaults to `false`. */
  invert?: boolean;
}

/** Result returned by {@link encode}. */
export interface EncodeResult {
  /** Matrix width and height in modules (including border). */
  size: number;
  /** Two-dimensional boolean matrix (`true` = dark, `false` = light). */
  data: boolean[][];
  /** Selected QR version (1..40). */
  version: number;
  /** Selected mask pattern (0..7). */
  mask: number;
}

/** Options for {@link encodeQR}. */
export interface QrOpts {
  ecc?: ErrorCorrection | EccLevel;
  encoding?: EncodingType;
  textEncoder?: (text: string) => Uint8Array;
  version?: number;
  mask?: number;
  border?: number;
  scale?: number;
  invert?: boolean;
}

const MAX_OUTPUT_SIZE = 1024;
const MAX_COMPACT_OUTPUT_SIZE = MAX_OUTPUT_SIZE * 4;

const ECC_SHORT_MAP: Readonly<Record<EccLevel, ErrorCorrection>> = {
  L: "low",
  M: "medium",
  Q: "quartile",
  H: "high",
};

const MODE_BITS: Readonly<Record<EncodingType, number>> = {
  numeric: 1,
  alphanumeric: 2,
  byte: 4,
};

const LENGTH_BITS: Readonly<
  Record<EncodingType, readonly [number, number, number]>
> = {
  numeric: [10, 12, 14],
  alphanumeric: [9, 11, 13],
  byte: [8, 16, 16],
};

// charCode -> ISO/IEC 18004 Table 5 alphanumeric value; -1 outside alphabet.
const ALNUM_VAL: Int8Array = /* @__PURE__ */ (() => {
  const t = new Int8Array(128).fill(-1);
  for (let i = 0; i < ALPHANUMERIC.length; i++) {
    t[ALPHANUMERIC.charCodeAt(i)] = i;
  }
  return t;
})();

const RS_TMP = /* @__PURE__ */ new Int32Array(8);

/** Reed-Solomon parity via word-parallel LFSR remainder (4 coefficients per word). */
function rsEcc(
  data: Uint8Array,
  gen: Uint8Array,
  mul32: Int32Array,
): Uint8Array {
  const eccWords = gen.length;
  const stride = mul32.length >>> 8;
  const last = stride - 1;
  const w = RS_TMP.fill(0, 0, stride);
  for (let i = 0; i < data.length; i++) {
    let cur = w[0] ?? 0;
    const off = ((data[i] ?? 0) ^ (cur & 0xff)) * stride;
    for (let k = 0; k < last; k++) {
      const next = w[k + 1] ?? 0;
      w[k] = ((cur >>> 8) | (next << 24)) ^ (mul32[off + k] ?? 0);
      cur = next;
    }
    w[last] = (cur >>> 8) ^ (mul32[off + last] ?? 0);
  }
  const res = new Uint8Array(eccWords);
  for (let j = 0; j < eccWords; j++) {
    res[j] = (w[j >>> 2] ?? 0) >>> (8 * (j & 3));
  }
  return res;
}

function capacity(ver: number, ecc: ErrorCorrection) {
  const bytes = BYTES[ver - 1] ?? 0;
  const words = WORDS_PER_BLOCK[ecc][ver - 1] ?? 0;
  const numBlocks = ECC_BLOCKS[ecc][ver - 1] ?? 1;
  const blockLen = Math.floor(bytes / numBlocks) - words;
  const shortBlocks = numBlocks - (bytes % numBlocks);
  return {
    words,
    numBlocks,
    shortBlocks,
    blockLen,
    capacity: (bytes - words * numBlocks) * 8,
  };
}

function lengthBitsFor(ver: number, type: EncodingType): number {
  const bucket = ver < 10 ? 0 : ver < 27 ? 1 : 2;
  return LENGTH_BITS[type][bucket];
}

function detectType(str: string): EncodingType {
  let type: EncodingType = "numeric";
  for (let i = 0; i < str.length; i++) {
    const v = ALNUM_VAL[str.charCodeAt(i)] ?? -1;
    if (v < 0) return "byte";
    if (v > 9) type = "alphanumeric";
  }
  return type;
}

/** Exact UTF-8 byte length matching WHATWG TextEncoder without allocating. */
function utf8Length(str: string): number {
  let length = 0;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) length++;
    else if (c < 0x800) length += 2;
    else if (c < 0xd800 || c > 0xdfff) length += 3;
    else if (c <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        length += 4;
        i++;
      } else {
        length += 3;
      }
    } else {
      length += 3;
    }
  }
  return length;
}

function byteCapacity(ver: number, ecc: ErrorCorrection): number {
  const lenBits = lengthBitsFor(ver, "byte");
  return Math.min(
    (1 << lenBits) - 1,
    Math.floor((capacity(ver, ecc).capacity - 4 - lenBits) / 8),
  );
}

/** Segment bits + terminator + padding + Reed-Solomon interleaving. */
function encodeData(
  ver: number,
  ecc: ErrorCorrection,
  text: string,
  type: EncodingType,
  utf8: Uint8Array | undefined,
): Uint8Array {
  const cap = capacity(ver, ecc);
  const lengthBits = lengthBitsFor(ver, type);
  const dataLen = type === "byte" ? (utf8?.length ?? 0) : text.length;
  if (dataLen >= 1 << lengthBits) {
    throw new RangeError("Capacity overflow");
  }
  const bytes = new Uint8Array(cap.capacity >>> 3);
  let acc = 0;
  let accBits = 0;
  let bytePos = 0;
  const push = (value: number, len: number) => {
    acc = (acc << len) | value;
    accBits += len;
    while (accBits >= 8) {
      accBits -= 8;
      bytes[bytePos++] = (acc >>> accBits) & 0xff;
    }
  };
  push(MODE_BITS[type], 4);
  push(dataLen, lengthBits);
  if (type === "numeric") {
    const numBits = [0, 4, 7, 10] as const;
    for (let i = 0; i < dataLen; i += 3) {
      const n = Math.min(3, dataLen - i);
      push(Number(text.slice(i, i + n)), numBits[n] ?? 0);
    }
  } else if (type === "alphanumeric") {
    for (let i = 0; i + 1 < dataLen; i += 2) {
      const hi = ALNUM_VAL[text.charCodeAt(i)] ?? 0;
      const lo = ALNUM_VAL[text.charCodeAt(i + 1)] ?? 0;
      push(hi * 45 + lo, 11);
    }
    if (dataLen & 1) {
      push(ALNUM_VAL[text.charCodeAt(dataLen - 1)] ?? 0, 6);
    }
  } else if (utf8 !== undefined) {
    for (let i = 0; i < utf8.length; i++) {
      push(utf8[i] ?? 0, 8);
    }
  }
  let bitPos = bytePos * 8 + accBits;
  if (bitPos > cap.capacity) {
    throw new RangeError("Capacity overflow");
  }
  if (accBits) {
    bytes[bytePos] = (acc << (8 - accBits)) & 0xff;
  }
  bitPos += Math.min(4, cap.capacity - bitPos);
  if (bitPos & 7) bitPos += 8 - (bitPos & 7);
  for (let i = bitPos >>> 3, pad = 0; i < bytes.length; i++, pad ^= 1) {
    bytes[i] = pad ? 0x11 : 0xec;
  }
  const { words, numBlocks, shortBlocks, blockLen } = cap;
  const rs = rsCached(words);
  const blocks: Uint8Array[] = [];
  const eccs: Uint8Array[] = [];
  for (let i = 0, pos = 0; i < numBlocks; i++) {
    const len = blockLen + (i < shortBlocks ? 0 : 1);
    const block = bytes.subarray(pos, pos + len);
    blocks.push(block);
    eccs.push(rsEcc(block, rs.gen, rs.mul32));
    pos += len;
  }
  const res = new Uint8Array(bytes.length + words * numBlocks);
  let p = 0;
  for (let i = 0; i <= blockLen; i++) {
    for (const b of blocks) {
      if (i < b.length) res[p++] = b[i] ?? 0;
    }
  }
  for (let i = 0; i < words; i++) {
    for (const e of eccs) {
      res[p++] = e[i] ?? 0;
    }
  }
  return res;
}

const TRANSPOSE_TMP = /* @__PURE__ */ new Int32Array(32);

/** 32x32 in-place bit-matrix transpose (butterfly network). */
function transpose32(a: Int32Array): void {
  const masks = [
    0x55555555, 0x33333333, 0x0f0f0f0f, 0x00ff00ff, 0x0000ffff,
  ] as const;
  for (let stage = 0; stage < 5; stage++) {
    const m = masks[stage] ?? 0;
    const s = 1 << stage;
    for (let i = 0; i < 32; i += s << 1) {
      for (let k = 0; k < s; k++) {
        const x = a[i + k] ?? 0;
        const y = a[i + k + s] ?? 0;
        const t = ((x >>> s) ^ y) & m;
        a[i + k] = x ^ (t << s);
        a[i + k + s] = y ^ t;
      }
    }
  }
}

/** Packed square bit matrix: LSB-first bits, `words` i32 per row. */
interface Mat {
  readonly size: number;
  readonly words: number;
  readonly v: Int32Array;
}

function createMat(size: number): Mat {
  const words = (size + 31) >>> 5;
  return { size, words, v: new Int32Array(words * size) };
}

function matSet(m: Mat, x: number, y: number, bit: number): void {
  const i = y * m.words + (x >>> 5);
  const b = 1 << (x & 31);
  const cur = m.v[i] ?? 0;
  m.v[i] = bit ? cur | b : cur & ~b;
}

function transposeMat(src: Mat, dst: Mat): void {
  const { size, words, v } = src;
  const tmp = TRANSPOSE_TMP;
  for (let by = 0; by < size; by += 32) {
    for (let bx = 0; bx < words; bx++) {
      const rows = Math.min(32, size - by);
      for (let r = 0; r < rows; r++) {
        tmp[r] = v[(by + r) * words + bx] ?? 0;
      }
      tmp.fill(0, rows);
      transpose32(tmp);
      for (let i = 0, dstY = bx * 32; i < 32 && dstY < size; i++, dstY++) {
        dst.v[dstY * dst.words + (by >>> 5)] = tmp[i] ?? 0;
      }
    }
  }
}

function runsPenaltyVertical(m: Mat): number {
  const { size, words, v } = m;
  const tail = size & 31 ? ~(-1 << (size & 31)) : -1;
  let score = 0;
  for (let wi = 0; wi < words; wi++) {
    const valid = wi === words - 1 ? tail : -1;
    const r0 = v[wi] ?? 0;
    const r1 = v[words + wi] ?? 0;
    const r2 = v[2 * words + wi] ?? 0;
    let r3 = v[3 * words + wi] ?? 0;
    let dPrev = -1;
    let d0 = r0 ^ r1;
    let d1 = r1 ^ r2;
    let d2 = r2 ^ r3;
    for (let y = 0, idx = 4 * words + wi; y <= size - 5; y++, idx += words) {
      const r4 = v[idx] ?? 0;
      const d3 = r3 ^ r4;
      const w = ~(d0 | d1 | d2 | d3) & valid;
      if (w) score += popcnt(w) + 2 * popcnt(w & dPrev);
      dPrev = d0;
      d0 = d1;
      d1 = d2;
      d2 = d3;
      r3 = r4;
    }
  }
  return score;
}

function finderPenaltyVertical(m: Mat): number {
  const { size, words, v } = m;
  const tail = size & 31 ? ~(-1 << (size & 31)) : -1;
  let count = 0;
  for (let wi = 0; wi < words; wi++) {
    const valid = wi === words - 1 ? tail : -1;
    let i = wi;
    let r0 = v[i] ?? 0;
    i += words;
    let r1 = v[i] ?? 0;
    i += words;
    let r2 = v[i] ?? 0;
    i += words;
    let r3 = v[i] ?? 0;
    i += words;
    let r4 = v[i] ?? 0;
    i += words;
    let r5 = v[i] ?? 0;
    i += words;
    let r6 = v[i] ?? 0;
    i += words;
    let r7 = v[i] ?? 0;
    i += words;
    let r8 = v[i] ?? 0;
    i += words;
    let r9 = v[i] ?? 0;
    for (let y = 0; y <= size - 11; y++) {
      i += words;
      const r10 = v[i] ?? 0;
      const m0 =
        valid & r0 & ~r1 & r2 & r3 & r4 & ~r5 & r6 & ~(r7 | r8 | r9 | r10);
      const m1 =
        valid & ~(r0 | r1 | r2 | r3) & r4 & ~r5 & r6 & r7 & r8 & ~r9 & r10;
      count += popcnt(m0) + popcnt(m1);
      r0 = r1;
      r1 = r2;
      r2 = r3;
      r3 = r4;
      r4 = r5;
      r5 = r6;
      r6 = r7;
      r7 = r8;
      r8 = r9;
      r9 = r10;
    }
  }
  return count;
}

function penaltyScore(
  m: Mat,
  t: Mat,
  limit = Number.POSITIVE_INFINITY,
): number {
  const { size, words, v } = m;
  const adjacent = runsPenaltyVertical(m) + runsPenaltyVertical(t);
  if (adjacent >= limit) return adjacent;
  const tail2 = ~(-1 << (size - 32 * (words - 1) - 1));
  let boxes = 0;
  let dark = 0;
  for (let y = 0; y < size; y++) {
    for (let wi = 0; wi < words; wi++) {
      const a0 = v[y * words + wi] ?? 0;
      dark += popcnt(a0);
      if (y === size - 1) continue;
      const a1 = v[(y + 1) * words + wi] ?? 0;
      const n0 = wi + 1 < words ? (v[y * words + wi + 1] ?? 0) : 0;
      const n1 = wi + 1 < words ? (v[(y + 1) * words + wi + 1] ?? 0) : 0;
      const eqV = ~(a0 ^ a1);
      const eqH0 = ~(a0 ^ ((a0 >>> 1) | (n0 << 31)));
      const eqH1 = ~(a1 ^ ((a1 >>> 1) | (n1 << 31)));
      let w = eqV & eqH0 & eqH1;
      if (wi === words - 1) w &= tail2;
      boxes += popcnt(w);
    }
  }
  const total = size * size;
  const darkSteps = Math.ceil(
    Math.max(0, Math.abs(dark * 100 - total * 50) - total * 5) / (total * 5),
  );
  const partial = adjacent + 3 * boxes + 10 * darkSteps;
  if (partial >= limit) return partial;
  return partial + 40 * (finderPenaltyVertical(m) + finderPenaltyVertical(t));
}

function drawInfo(
  m: Mat,
  ver: number,
  ecc: ErrorCorrection,
  mask: number,
): void {
  const size = m.size;
  const bits = formatBits(ecc, mask);
  for (let i = 0; i < 15; i++) {
    const bit = (bits >> i) & 1;
    if (i < 6) matSet(m, 8, i, bit);
    else if (i < 8) matSet(m, 8, i + 1, bit);
    else if (i === 8) matSet(m, 7, 8, bit);
    else matSet(m, 14 - i, 8, bit);
    if (i < 8) matSet(m, size - 1 - i, 8, bit);
    else matSet(m, 8, size - 15 + i, bit);
  }
  matSet(m, 8, size - 8, 1);
  if (ver >= 7) {
    const vbits = versionBits(ver);
    for (let i = 0; i < 18; i++) {
      const bit = (vbits >> i) & 1;
      const x = size - 11 + (i % 3);
      const y = (i / 3) | 0;
      matSet(m, x, y, bit);
      matSet(m, y, x, bit);
    }
  }
}

interface SymCache {
  readonly ver: number;
  readonly tpl: Int32Array;
  readonly pos: Uint16Array;
  readonly pair: Int32Array;
  readonly planes: readonly Int32Array[];
  readonly planesT: readonly Int32Array[];
  readonly work: readonly [Mat, Mat, Mat, Mat];
}

let symCache: SymCache | undefined;

function buildSymCache(ver: number): SymCache {
  const size = 21 + 4 * (ver - 1);
  const m = createMat(size);
  const fun = new Uint8Array(size * size);
  const setF = (x: number, y: number, bit: number) => {
    matSet(m, x, y, bit);
    fun[y * size + x] = 1;
  };
  const finderOrigins: readonly (readonly [number, number])[] = [
    [0, 0],
    [size - 7, 0],
    [0, size - 7],
  ];
  for (const [fx, fy] of finderOrigins) {
    for (let dy = -1; dy < 8; dy++) {
      for (let dx = -1; dx < 8; dx++) {
        const x = fx + dx;
        const y = fy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const on =
          dx >= 0 &&
          dx < 7 &&
          dy >= 0 &&
          dy < 7 &&
          (dx === 0 ||
            dx === 6 ||
            dy === 0 ||
            dy === 6 ||
            (dx > 1 && dx < 5 && dy > 1 && dy < 5));
        setF(x, y, on ? 1 : 0);
      }
    }
  }
  const align = alignmentPatterns(ver);
  for (const ay of align) {
    for (const ax of align) {
      if (fun[ay * size + ax]) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const on = Math.max(Math.abs(dx), Math.abs(dy)) !== 1;
          setF(ax + dx, ay + dy, on ? 1 : 0);
        }
      }
    }
  }
  for (let i = 0; i < size; i++) {
    if (!fun[6 * size + i]) setF(i, 6, i % 2 === 0 ? 1 : 0);
    if (!fun[i * size + 6]) setF(6, i, i % 2 === 0 ? 1 : 0);
  }
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      setF(8, i, 0);
      setF(i, 8, 0);
    }
    if (i < 8) {
      setF(size - 1 - i, 8, 0);
      setF(8, size - 1 - i, 0);
    }
  }
  if (ver >= 7) {
    for (let i = 0; i < 18; i++) {
      const x = size - 11 + (i % 3);
      const y = (i / 3) | 0;
      setF(x, y, 0);
      setF(y, x, 0);
    }
  }
  const planes: Mat[] = [];
  for (let i = 0; i < 8; i++) planes.push(createMat(size));
  const posBuf = new Uint16Array(size * size);
  let n = 0;
  for (
    let xOffset = size - 1, dir = -1, y = size - 1;
    xOffset > 0;
    xOffset -= 2, dir = -dir
  ) {
    if (xOffset === 6) xOffset = 5;
    for (; ; y += dir) {
      for (let j = 0; j < 2; j++) {
        const x = xOffset - j;
        if (fun[y * size + x]) continue;
        const wi = y * m.words + (x >>> 5);
        posBuf[n++] = (wi << 5) | (x & 31);
        for (let p = 0, mb = maskBits(x, y); mb; p++, mb >>= 1) {
          const plane = planes[p];
          if (mb & 1 && plane !== undefined) {
            plane.v[wi] = (plane.v[wi] ?? 0) | (1 << (x & 31));
          }
        }
      }
      if (y + dir < 0 || y + dir >= size) break;
    }
  }
  const pair = new Int32Array(n >>> 1);
  for (let i = 0; i + 1 < n; i += 2) {
    const a = posBuf[i] ?? 0;
    const b = posBuf[i + 1] ?? 0;
    if (a >>> 5 === b >>> 5 && (a & 31) === (b & 31) + 1) {
      pair[i >>> 1] = ((a >>> 5) << 6) | ((b & 31) << 1) | 1;
    }
  }
  const planesT = planes.map((p) => {
    const t = createMat(size);
    transposeMat(p, t);
    return t.v;
  });
  return {
    ver,
    tpl: m.v,
    pos: posBuf.slice(0, n),
    pair,
    planes: planes.map((p) => p.v),
    planesT,
    work: [createMat(size), createMat(size), createMat(size), createMat(size)],
  };
}

function drawSymbol(
  ver: number,
  ecc: ErrorCorrection,
  data: Uint8Array,
  maskIdx?: number,
): { mat: Mat; mask: number } {
  if (symCache === undefined || symCache.ver !== ver) {
    symCache = buildSymCache(ver);
  }
  const { tpl, pos, pair, planes, planesT, work } = symCache;
  const [m, t, cand, candT] = work;
  m.v.set(tpl);
  const need = Math.min(8 * data.length, pos.length);
  for (let i = 0; i < need; i += 2) {
    const two = ((data[i >>> 3] ?? 0) >>> (6 - (i & 7))) & 3;
    if (two === 0) continue;
    const pr = pair[i >>> 1] ?? 0;
    if (pr & 1) {
      const idx = pr >>> 6;
      m.v[idx] = (m.v[idx] ?? 0) | (two << ((pr >>> 1) & 31));
    } else {
      if (two & 2) {
        const p = pos[i] ?? 0;
        const idx = p >>> 5;
        m.v[idx] = (m.v[idx] ?? 0) | (1 << (p & 31));
      }
      if (two & 1) {
        const p = pos[i + 1] ?? 0;
        const idx = p >>> 5;
        m.v[idx] = (m.v[idx] ?? 0) | (1 << (p & 31));
      }
    }
  }
  let mask = maskIdx;
  if (mask === undefined) {
    transposeMat(m, t);
    let bestScore = Number.POSITIVE_INFINITY;
    mask = 0;
    for (let p = 0; p < 8; p++) {
      const pv = planes[p];
      const ptv = planesT[p];
      if (pv === undefined || ptv === undefined) continue;
      for (let i = 0; i < cand.v.length; i++) {
        cand.v[i] = (m.v[i] ?? 0) ^ (pv[i] ?? 0);
        candT.v[i] = (t.v[i] ?? 0) ^ (ptv[i] ?? 0);
      }
      const score = penaltyScore(cand, candT, bestScore);
      if (score < bestScore) {
        bestScore = score;
        mask = p;
      }
    }
  }
  const pv = planes[mask];
  if (pv !== undefined) {
    for (let i = 0; i < m.v.length; i++) {
      m.v[i] = (m.v[i] ?? 0) ^ (pv[i] ?? 0);
    }
  }
  drawInfo(m, ver, ecc, mask);
  return { mat: m, mask };
}

function asSafeInt(n: unknown, title: string): number {
  if (typeof n !== "number") {
    throw new TypeError(`"${title}" expected number, got type=${typeof n}`);
  }
  if (!Number.isSafeInteger(n)) {
    throw new RangeError(`"${title}" expected safe integer, got ${n}`);
  }
  return n;
}

function isUint8Array(a: unknown): a is Uint8Array {
  return (
    a instanceof Uint8Array ||
    (ArrayBuffer.isView(a) &&
      a.constructor.name === "Uint8Array" &&
      "BYTES_PER_ELEMENT" in a &&
      a.BYTES_PER_ELEMENT === 1)
  );
}

function normalizeEcc(
  ecc: ErrorCorrection | EccLevel | undefined,
  defaultEcc: ErrorCorrection,
): ErrorCorrection {
  if (ecc === undefined) return defaultEcc;
  if (ecc in ECC_SHORT_MAP) return ECC_SHORT_MAP[ecc as EccLevel];
  if (ECC_LEVELS.includes(ecc as ErrorCorrection)) {
    return ecc as ErrorCorrection;
  }
  throw new RangeError(`Invalid ecc=${String(ecc)}`);
}

interface Raster {
  readonly m: Mat;
  readonly W: number;
  readonly map: Int32Array;
  readonly invert: boolean;
}

function renderRaw(r: Raster): boolean[][] {
  const { m, W, map, invert } = r;
  const res: boolean[][] = new Array(W);
  const { words, v } = m;
  for (let y = 0; y < W; y++) {
    const my = map[y] ?? -1;
    const row: boolean[] = new Array(W);
    if (my < 0) {
      for (let x = 0; x < W; x++) row[x] = invert;
    } else {
      const base = my * words;
      for (let x = 0; x < W; x++) {
        const mx = map[x] ?? -1;
        const dark =
          mx >= 0 && (((v[base + (mx >>> 5)] ?? 0) >>> (mx & 31)) & 1) === 1;
        row[x] = invert ? !dark : dark;
      }
    }
    res[y] = row;
  }
  return res;
}

const GLYPH = ["█", "▀", "▄", " "] as const;

function renderAscii(r: Raster): string {
  const { m, W, map, invert } = r;
  const { words, v } = m;
  let out = "";
  for (let y = 0; y < W; y += 2) {
    const my0 = map[y] ?? -1;
    const my1 = y + 1 < W ? (map[y + 1] ?? -1) : -2;
    const b0 = my0 * words;
    const b1 = my1 * words;
    for (let x = 0; x < W; x++) {
      const mx = map[x] ?? -1;
      const d0 =
        mx >= 0 &&
        my0 >= 0 &&
        (((v[b0 + (mx >>> 5)] ?? 0) >>> (mx & 31)) & 1) === 1;
      const top = invert ? !d0 : d0;
      const bot =
        my1 === -2
          ? true
          : invert
            ? !(
                mx >= 0 &&
                my1 >= 0 &&
                (((v[b1 + (mx >>> 5)] ?? 0) >>> (mx & 31)) & 1) === 1
              )
            : mx >= 0 &&
              my1 >= 0 &&
              (((v[b1 + (mx >>> 5)] ?? 0) >>> (mx & 31)) & 1) === 1;
      const g = (top ? 2 : 0) | (bot ? 1 : 0);
      out += GLYPH[g] ?? " ";
    }
    out += "\n";
  }
  return out;
}

function renderSvg(r: Raster): string {
  const { m, W, map, invert } = r;
  const { words, v } = m;
  let path = "";
  for (let y = 0; y < W; y++) {
    const my = map[y] ?? -1;
    const base = my * words;
    for (let x = 0; x < W; x++) {
      const mx = map[x] ?? -1;
      const raw =
        mx >= 0 &&
        my >= 0 &&
        (((v[base + (mx >>> 5)] ?? 0) >>> (mx & 31)) & 1) === 1;
      if (invert ? !raw : raw) {
        path += `M${x} ${y}h1v1h-1z`;
      }
    }
  }
  return `<svg viewBox="0 0 ${W} ${W}" xmlns="http://www.w3.org/2000/svg"><path d="${path}"/></svg>`;
}

interface InternalEncodeParams {
  text: string;
  ecc: ErrorCorrection;
  encoding?: EncodingType;
  textEncoder?: (text: string) => Uint8Array;
  minVersion: number;
  maxVersion: number;
  mask?: number;
}

function encodeSymbol(params: InternalEncodeParams): {
  mat: Mat;
  version: number;
  mask: number;
} {
  const { text, ecc, minVersion, maxVersion, textEncoder } = params;
  const encoding =
    params.encoding !== undefined ? params.encoding : detectType(text);
  if (!(encoding in LENGTH_BITS)) {
    throw new RangeError(`Invalid encoding=${String(encoding)}`);
  }
  if (encoding !== "byte") {
    const limit = encoding === "numeric" ? 10 : ALPHANUMERIC.length;
    for (let i = 0; i < text.length; i++) {
      const v = ALNUM_VAL[text.charCodeAt(i)] ?? -1;
      if (v < 0 || v >= limit) {
        const ch = String.fromCodePoint(text.codePointAt(i) ?? 0);
        throw new RangeError(
          `Unknown character "${ch}" for ${encoding} encoding`,
        );
      }
    }
  }
  if (encoding === "byte" && textEncoder === undefined) {
    const maxBytes = byteCapacity(maxVersion, ecc);
    if (text.length > maxBytes || utf8Length(text) > maxBytes) {
      throw new RangeError("Data too long");
    }
  }
  const utf8 =
    encoding === "byte"
      ? (textEncoder !== undefined
          ? textEncoder
          : (s: string) => new TextEncoder().encode(s))(text)
      : undefined;
  if (utf8 !== undefined && !isUint8Array(utf8)) {
    throw new TypeError(
      `"textEncoder" expected Uint8Array, got type=${typeof utf8}`,
    );
  }
  const dataLen = encoding === "byte" ? (utf8?.length ?? 0) : text.length;
  const numericRemainderBits = [0, 4, 7] as const;
  const encodedBits =
    encoding === "numeric"
      ? Math.floor(dataLen / 3) * 10 + (numericRemainderBits[dataLen % 3] ?? 0)
      : encoding === "alphanumeric"
        ? Math.floor(dataLen / 2) * 11 + (dataLen % 2) * 6
        : dataLen * 8;
  let version = minVersion;
  for (; version <= maxVersion; version++) {
    const lenBits = lengthBitsFor(version, encoding);
    if (
      dataLen < 1 << lenBits &&
      4 + lenBits + encodedBits <= capacity(version, ecc).capacity
    ) {
      break;
    }
  }
  if (version > maxVersion) {
    throw new RangeError("Data too long");
  }
  const codewords = encodeData(version, ecc, text, encoding, utf8);
  const { mat, mask } = drawSymbol(version, ecc, codewords, params.mask);
  return { mat, version, mask };
}

function buildRaster(
  mat: Mat,
  border: number,
  scale: number,
  invert: boolean,
  maxOutputSize: number,
): Raster {
  const W = (mat.size + 2 * border) * scale;
  if (W > maxOutputSize) {
    throw new RangeError(
      `Output size ${W}x${W} exceeds max ${maxOutputSize}, reduce border/scale`,
    );
  }
  const map = new Int32Array(W);
  for (let i = 0; i < W; i++) {
    const f = Math.floor(i / scale) - border;
    map[i] = f >= 0 && f < mat.size ? f : -1;
  }
  return { m: mat, W, map, invert };
}

/**
 * Encodes a string into a QR code matrix.
 * Drop-in compatible with `uqr`'s `encode(value, { ecc: "M", border: 0 })`.
 */
export function encode(value: string, options?: EncodeOptions): EncodeResult {
  if (typeof value !== "string") {
    throw new TypeError(`"value" expected string, got type=${typeof value}`);
  }
  if (
    options !== undefined &&
    (typeof options !== "object" || options === null || Array.isArray(options))
  ) {
    throw new TypeError(
      `"options" expected object, got type=${typeof options}`,
    );
  }
  const ecc = normalizeEcc(options?.ecc, "low");
  const minVersion =
    options?.minVersion === undefined
      ? 1
      : asVersion(options.minVersion, "minVersion");
  const maxVersion =
    options?.maxVersion === undefined
      ? 40
      : asVersion(options.maxVersion, "maxVersion");
  if (minVersion > maxVersion) {
    throw new RangeError(
      `minVersion (${minVersion}) cannot exceed maxVersion (${maxVersion})`,
    );
  }
  const rawMask = options?.mask;
  let maskOpt: number | undefined;
  if (rawMask !== undefined && rawMask !== -1) {
    const m = asSafeInt(rawMask, "options.mask");
    if (m < 0 || m > 7) {
      throw new RangeError(`Invalid mask=${m}. Expected integer in [0..7]`);
    }
    maskOpt = m;
  }
  const border =
    options?.border === undefined
      ? 1
      : asSafeInt(options.border, "options.border");
  if (border < 0) {
    throw new RangeError(`Invalid border=${border}. Expected integer >= 0`);
  }
  const invert = Boolean(options?.invert);
  const { mat, version, mask } = encodeSymbol({
    text: value,
    ecc,
    minVersion,
    maxVersion,
    mask: maskOpt,
  });
  const raster = buildRaster(mat, border, 1, invert, MAX_OUTPUT_SIZE);
  return {
    size: raster.W,
    data: renderRaw(raster),
    version,
    mask,
  };
}

/**
 * Encodes a QR code in `raw` (`boolean[][]`), `svg`, or `ascii` format.
 */
export function encodeQR(
  text: string,
  output?: "raw",
  opts?: QrOpts,
): boolean[][];
export function encodeQR(
  text: string,
  output: "ascii" | "svg",
  opts?: QrOpts,
): string;
export function encodeQR(
  text: string,
  output: Output = "raw",
  opts: QrOpts = {},
): boolean[][] | string {
  if (typeof text !== "string") {
    throw new TypeError(`"text" expected string, got type=${typeof text}`);
  }
  if (typeof output !== "string") {
    throw new TypeError(`"output" expected string, got type=${typeof output}`);
  }
  if (typeof opts !== "object" || opts === null || Array.isArray(opts)) {
    throw new TypeError(`"opts" expected object, got type=${typeof opts}`);
  }
  const ecc = normalizeEcc(opts.ecc, "medium");
  const ver =
    opts.version === undefined ? undefined : asVersion(opts.version, "version");
  let maskOpt: number | undefined;
  if (opts.mask !== undefined && opts.mask !== -1) {
    const m = asSafeInt(opts.mask, "opts.mask");
    if (m < 0 || m > 7) {
      throw new RangeError(`Invalid mask=${m}. Expected integer in [0..7]`);
    }
    maskOpt = m;
  }
  const border =
    opts.border === undefined ? 2 : asSafeInt(opts.border, "opts.border");
  if (border < 0) {
    throw new RangeError(`Invalid border=${border}. Expected integer >= 0`);
  }
  const scale =
    opts.scale === undefined ? 1 : asSafeInt(opts.scale, "opts.scale");
  if (scale <= 0 || scale > MAX_OUTPUT_SIZE) {
    throw new RangeError(`Invalid scale=${scale}`);
  }
  const { mat } = encodeSymbol({
    text,
    ecc,
    encoding: opts.encoding,
    textEncoder: opts.textEncoder,
    minVersion: ver ?? 1,
    maxVersion: ver ?? 40,
    mask: maskOpt,
  });
  const maxSize =
    output === "ascii" ? MAX_COMPACT_OUTPUT_SIZE : MAX_OUTPUT_SIZE;
  const raster = buildRaster(mat, border, scale, Boolean(opts.invert), maxSize);
  if (output === "raw") return renderRaw(raster);
  if (output === "ascii") return renderAscii(raster);
  if (output === "svg") return renderSvg(raster);
  throw new RangeError(`Unknown output: ${String(output)}`);
}

export default encodeQR;
