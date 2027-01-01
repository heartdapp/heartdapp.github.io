/**
 * Shared ISO/IEC 18004 QR tables and Galois Field / Reed-Solomon primitives.
 *
 * Kept separate from both the encoder (`index.ts`) and decoder (`decode.ts`) so
 * importing `@heartdapp/qr` never pulls the decoder into the initial bundle and
 * lazy-loading `@heartdapp/qr/decode` reuses these tables.
 *
 * Adapted from `qr` by Paul Miller (https://paulmillr.com), MIT License.
 */

/** Error correction mode. low: 7%, medium: 15%, quartile: 25%, high: 30%. */
export type ErrorCorrection = "low" | "medium" | "quartile" | "high";

/** QR version: 1..40, determines symbol size (21..177). */
export type Version = number;

/** QR mask pattern index (0..7). */
export type Mask = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** Width and height pair in pixels. */
export interface Size {
  height: number;
  width: number;
}

/**
 * ISO/IEC 18004:2024 Table 1: total codewords by version (0-indexed for ver 1..40).
 */
export const BYTES: readonly number[] = /* @__PURE__ */ (() => {
  const res: number[] = [];
  for (let ver = 1; ver <= 40; ver++) {
    let bits = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      const align = Math.floor(ver / 7) + 2;
      bits -= (25 * align - 10) * align - 55;
      if (ver >= 7) bits -= 36;
    }
    res.push(bits >>> 3);
  }
  return res;
})();

/** All error-correction levels in spec table order. */
export const ECC_LEVELS: readonly ErrorCorrection[] = [
  "low",
  "medium",
  "quartile",
  "high",
];

/** ISO/IEC 18004:2024 Table 9: ECC codewords per block, by level and version. */
export const WORDS_PER_BLOCK: Readonly<
  Record<ErrorCorrection, readonly number[]>
> = {
  low: [
    7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28,
    28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
    30, 30,
  ],
  medium: [
    10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26,
    26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28,
    28, 28,
  ],
  quartile: [
    13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26,
    30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
    30, 30,
  ],
  high: [
    17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26,
    28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
    30, 30,
  ],
};

/** ISO/IEC 18004:2024 Table 9: error-correction block count by level and version. */
export const ECC_BLOCKS: Readonly<Record<ErrorCorrection, readonly number[]>> =
  {
    low: [
      1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10,
      12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25,
    ],
    medium: [
      1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17,
      18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49,
    ],
    quartile: [
      1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23,
      23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65,
      68,
    ],
    high: [
      1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25,
      34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77,
      81,
    ],
  };

/** ISO/IEC 18004:2024 §7.9.1 Table 12: error-correction-level format indicators. */
export const EC_CODE: Readonly<Record<ErrorCorrection, number>> = {
  low: 1,
  medium: 0,
  quartile: 3,
  high: 2,
};

/** ISO/IEC 18004:2024 Table 5: alphanumeric characters in value order. */
export const ALPHANUMERIC = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";

export function asVersion(ver: unknown, name = "version"): number {
  if (typeof ver !== "number") {
    throw new TypeError(`"${name}" expected number, got type=${typeof ver}`);
  }
  if (!Number.isSafeInteger(ver)) {
    throw new RangeError(`"${name}" expected safe integer, got ${ver}`);
  }
  if (ver < 1 || ver > 40) {
    throw new RangeError(`Invalid ${name}=${ver}. Expected integer in [1..40]`);
  }
  return ver;
}

/** Alignment pattern center coordinates for a QR version (ISO/IEC 18004 Annex E). */
export function alignmentPatterns(ver: number): number[] {
  const validVer = asVersion(ver);
  if (validVer === 1) return [];
  const last = 21 + 4 * (validVer - 1) - 7;
  const count = Math.ceil((last - 6) / 28);
  let interval = Math.floor((last - 6) / count);
  if (interval % 2) interval += 1;
  else if (((last - 6) % count) * 2 >= count) interval += 2;
  const res = [6];
  for (let m = 1; m < count; m++) res.push(last - (count - m) * interval);
  res.push(last);
  return res;
}

/** BCH-protected masked format word (ISO/IEC 18004 §7.9.1 / Annex C.2). */
export function formatBits(ecc: ErrorCorrection, mask: number): number {
  const data = (EC_CODE[ecc] << 3) | mask;
  let d = data;
  for (let i = 0; i < 10; i++) d = (d << 1) ^ ((d >> 9) * 0b10100110111);
  return ((data << 10) | d) ^ 0b101010000010010;
}

/** Golay-protected 18-bit version word (ISO/IEC 18004 §7.10 / Annex D.2). */
export function versionBits(ver: number): number {
  let d = ver;
  for (let i = 0; i < 12; i++) d = (d << 1) ^ ((d >> 11) * 0b1111100100101);
  return (ver << 12) | d;
}

/**
 * GF(2^8) exp/log tables with the QR primitive polynomial 0x11d.
 * EXP is doubled so products of two logs index it without a modulo.
 */
export const GF256: { readonly exp: Uint8Array; readonly log: Uint8Array } =
  /* @__PURE__ */ (() => {
    const exp = new Uint8Array(510);
    const log = new Uint8Array(256);
    for (let i = 0, x = 1; i < 255; i++) {
      exp[i] = x;
      exp[i + 255] = x;
      log[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    return { exp, log };
  })();

/** Reed-Solomon generator polynomial (leading 1 dropped). */
function rsGenerator(eccWords: number): Uint8Array {
  const { exp, log } = GF256;
  const gen = new Uint8Array(eccWords);
  gen[eccWords - 1] = 1;
  for (let i = 0, root = 1; i < eccWords; i++) {
    const logRoot = log[root] ?? 0;
    for (let j = 0; j < eccWords; j++) {
      const c = gen[j] ?? 0;
      const prod = c ? (exp[(log[c] ?? 0) + logRoot] ?? 0) : 0;
      gen[j] = prod ^ (j + 1 < eccWords ? (gen[j + 1] ?? 0) : 0);
    }
    root = exp[logRoot + 1] ?? 0;
  }
  return gen;
}

export interface RsCache {
  readonly gen: Uint8Array;
  readonly mul32: Int32Array;
}

const RS_CACHE: (RsCache | undefined)[] = [];

/**
 * Lazily cached Reed-Solomon generator and packed 4-byte-per-word multiplier table.
 */
export function rsCached(eccWords: number): RsCache {
  const cached = RS_CACHE[eccWords];
  if (cached !== undefined) return cached;
  const gen = rsGenerator(eccWords);
  const { exp, log } = GF256;
  const stride = (eccWords + 3) >>> 2;
  const mul32 = new Int32Array(256 * stride);
  for (let f = 1; f < 256; f++) {
    const lf = log[f] ?? 0;
    for (let j = 0; j < eccWords; j++) {
      const c = gen[j] ?? 0;
      if (c) {
        const idx = f * stride + (j >>> 2);
        const prod = exp[(log[c] ?? 0) + lf] ?? 0;
        mul32[idx] = (mul32[idx] ?? 0) | (prod << (8 * (j & 3)));
      }
    }
  }
  const entry: RsCache = { gen, mul32 };
  RS_CACHE[eccWords] = entry;
  return entry;
}

/** ISO/IEC 18004 Table 10 mask predicates packed as an 8-bit bitmask. */
function maskCalc(x: number, y: number): number {
  const x2 = x % 2;
  const y2 = y % 2;
  const x3 = x % 3;
  const xy3 = (x3 * (y % 3)) % 3;
  const xy2 = x2 & y2;
  let bits = 0;
  if (x2 === y2) bits |= 1;
  if (y2 === 0) bits |= 2;
  if (x3 === 0) bits |= 4;
  if ((x + y) % 3 === 0) bits |= 8;
  if ((Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0) bits |= 16;
  if (xy2 + xy3 === 0) bits |= 32;
  if ((xy2 + xy3) % 2 === 0) bits |= 64;
  if (((x2 ^ y2) + xy3) % 2 === 0) bits |= 128;
  return bits;
}

const MASK_TABLE: Uint8Array = /* @__PURE__ */ (() => {
  const t = new Uint8Array(72);
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < 6; x++) {
      t[y * 6 + x] = maskCalc(x, y);
    }
  }
  return t;
})();

export function maskBits(x: number, y: number): number {
  return MASK_TABLE[(y % 12) * 6 + (x % 6)] ?? 0;
}

const POP16: Uint8Array = /* @__PURE__ */ (() => {
  const t = new Uint8Array(1 << 16);
  for (let i = 1; i < t.length; i++) {
    t[i] = (t[i >>> 1] ?? 0) + (i & 1);
  }
  return t;
})();

export function popcnt(n: number): number {
  return (POP16[n & 0xffff] ?? 0) + (POP16[n >>> 16] ?? 0);
}
