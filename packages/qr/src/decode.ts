/**
 * Zero-dependency ISO/IEC 18004 QR code camera frame decoder.
 *
 * Strictly separated from the encoder (`index.ts`) — imports only shared tables
 * and math from `shared.ts` so `@heartdapp/qr/decode` can be dynamically
 * imported on demand without bloating initial page bundles.
 *
 * Builds a four-level grayscale pyramid, lazily binarizes and searches from
 * coarse layers toward native resolution, and supports high-resolution fine
 * sampling after low-resolution finder detection.
 *
 * Adapted from `qr` by Paul Miller (https://paulmillr.com), MIT License.
 */
import {
  ALPHANUMERIC,
  BYTES,
  ECC_BLOCKS,
  ECC_LEVELS,
  formatBits,
  GF256,
  maskBits,
  popcnt,
  rsCached,
  type Size,
  versionBits,
  WORDS_PER_BLOCK,
} from "./shared.js";

export type { Size };

/** Input image accepted by {@link decodeQR}. Compatible with `ImageData`. */
export interface ImageInput extends Size {
  data: Uint8Array | Uint8ClampedArray | number[];
}

/** Normalized byte-backed image returned to decoder callbacks. */
export interface Image extends Size {
  data: Uint8Array | Uint8ClampedArray;
}

export interface Point {
  x: number;
  y: number;
}

export type Quad = [Point, Point, Point, Point];

export interface FinderPoint extends Point {
  moduleSize: number;
  corners: Quad;
}

export interface FinderPoints {
  tl: FinderPoint;
  tr: FinderPoint;
  /** Projected virtual fourth finder-center position. */
  br: Point;
  bl: FinderPoint;
  /** Alignment patterns actually located during this sampling attempt. */
  aligners: FinderPoint[];
  /** Projected outer QR edges, clockwise from top-left. */
  bounds: Quad;
  /** Projected QR edges plus one module of overlay padding. */
  outline: Quad;
  /** Axis-aligned bounds of the finder-derived QR square. */
  boundingBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export type DecodeFormat =
  | "RGB"
  | "I420"
  | "I420P10"
  | "I420P12"
  | "I420A"
  | "I422"
  | "I444"
  | "NV12"
  | "RGBA"
  | "RGBX"
  | "BGRA"
  | "BGRX";

export interface DecodeOpts {
  /**
   * Source pixel format. Planar formats read a tight Y plane at offset zero.
   * RGB/RGBA is detected by exact data length when omitted.
   */
  format?: DecodeFormat;
  /** Retry-effort tier; 1 keeps only mandatory work, larger values admit more hypotheses. */
  effort?: number;
  /** Milliseconds available to optional retries; defaults to one 60-FPS frame budget. */
  timeLimit?: number;
  /**
   * Skip finder search on the native layer when its shorter side exceeds this many pixels.
   * Defaults to Infinity.
   */
  nativeLimit?: number;
  /** Custom byte-to-text decoder used for byte segments; receives the active ECI designator. */
  textDecoder?: (bytes: Uint8Array, eci?: number) => string;
  /** Fired once when a QR search succeeds or terminally fails. */
  pointsOnDetect?: (points: FinderPoints, result: string | Error) => void;
  /** Fired with the final sampled module grid as a 1px-per-module RGBA image. */
  imageOnResult?: (img: Image) => void;
  /** Debug callback fired with each binarized layer as an RGBA image. */
  imageOnBitmap?: (img: Image) => void;
}

export interface QRScannerOpts extends DecodeOpts {
  maxSize: Size;
  /** Bytes reserved per maximum-size input pixel for direct external writes. */
  stride?: number;
}

export interface QRLayout {
  offset: number;
  stride: number;
}

export interface QRLayer {
  bitmap: Int32Array;
  blockHeight: number;
  blockWidth: number;
  blocks: Uint8Array;
  cuts: Int16Array;
  height: number;
  luma: Uint8Array;
  patternCount: number;
  patterns: Float64Array;
  used: boolean;
  width: number;
  words: number;
}

export type DecodeResult = string | Error;
export type DecodeQR = (image: ImageInput, opts?: DecodeOpts) => string;

interface InputFormat {
  readonly step: 1 | 2 | 3 | 4;
  readonly bits: 8 | 10 | 12;
}

interface Luma {
  width: number;
  height: number;
  data: Uint8Array;
}

interface Plane {
  d: Uint8Array;
  cut: Int16Array;
  W: number;
  H: number;
  bw: number;
  sh: number;
}

interface Pattern {
  x: number;
  y: number;
  ms: number;
}

interface Triple {
  tl: Pattern;
  tr: Pattern;
  bl: Pattern;
}

interface LocatedAligner {
  point: Point;
  x: number;
  y: number;
}

interface Ctx {
  opts: DecodeOpts;
  scale: number;
  ox: number;
  oy: number;
  fine?: { luma: Luma; r: number };
}

interface ScannerTriple extends Triple {
  inverted: boolean;
  tlIndex: number;
  trIndex: number;
  blIndex: number;
}

interface ScannerLayer extends QRLayer {
  readonly lumaWords: Int32Array | undefined;
  readonly plane: Plane;
  readonly context: Ctx;
  search: boolean;
  found: boolean;
  inverted: Uint8Array;
  readonly sets: Float64Array;
  setCount: number;
  setCursor: number;
  setsReady: boolean;
  pickSum: number;
  pickLo: number;
  pickHi: number;
}

const isLE: boolean = /* @__PURE__ */ (() =>
  new Uint8Array(new Uint32Array([0x11223344]).buffer)[0] === 0x44)();

function cap(value: number, min?: number, max?: number): number {
  let result = value;
  if (max !== undefined) result = Math.min(result, max);
  if (min !== undefined) result = Math.max(result, min);
  return result;
}

// --- Reed-Solomon GF(2^8) helpers ---
const { exp: EXP, log: LOG } = GF256;
const mul = (a: number, b: number): number =>
  a && b ? (EXP[(LOG[a] ?? 0) + (LOG[b] ?? 0)] ?? 0) : 0;
const inv = (a: number): number => EXP[255 - (LOG[a] ?? 0)] ?? 0;

// Bound input dimensions and arena allocation size for camera-sized inputs.
const MAX_IMAGE_SIDE = 4096;
const MAX_ARENA_BYTES = 64 * 1024 * 1024;

function validateSize(size: Size, name: '"img"' | '"maxSize"'): number {
  if (size === null || typeof size !== "object") {
    throw new TypeError(`${name} expected object with width and height`);
  }
  if (!Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height)) {
    throw new TypeError(`${name} expected safe integer width and height`);
  }
  if (size.width <= 0 || size.height <= 0) {
    throw new RangeError(`${name} expected positive width and height`);
  }
  if (size.width > MAX_IMAGE_SIDE || size.height > MAX_IMAGE_SIDE) {
    throw new RangeError(
      `${name} expected width and height <= ${MAX_IMAGE_SIDE}, got ${size.width}x${size.height}`,
    );
  }
  return size.width * size.height;
}

function darkToImage(
  width: number,
  height: number,
  dk: (x: number, y: number) => number,
): Image {
  const data = new Uint8Array(width * height * 4);
  let i = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = dk(x, y) ? 0 : 255;
      data[i] = color;
      data[i + 1] = color;
      data[i + 2] = color;
      data[i + 3] = 255;
      i += 4;
    }
  }
  return { width, height, data };
}

type Part = string | [bytes: Uint8Array, eci: number];
type Decoded = string | Part[];
type Attempt = DecodeResult;

const FAIL = /* @__PURE__ */ Object.freeze({
  data: Object.freeze(new Error("data")),
  dimension: Object.freeze(new Error("dimension")),
  finder: Object.freeze(new Error("finder")),
  format: Object.freeze(new Error("format")),
  alignment: Object.freeze(new Error("alignment")),
  rs: Object.freeze(new Error("rs")),
  timing: Object.freeze(new Error("timing")),
  version: Object.freeze(new Error("version")),
});

const ECI_ENCODINGS: Readonly<Record<number, string>> = {
  1: "iso-8859-1",
  2: "ibm437",
  3: "iso-8859-1",
  4: "iso-8859-2",
  5: "iso-8859-3",
  6: "iso-8859-4",
  7: "iso-8859-5",
  8: "iso-8859-6",
  9: "iso-8859-7",
  10: "iso-8859-8",
  11: "iso-8859-9",
  13: "iso-8859-11",
  15: "iso-8859-13",
  16: "iso-8859-14",
  17: "iso-8859-15",
  18: "iso-8859-16",
  20: "shift-jis",
  21: "windows-1250",
  22: "windows-1251",
  23: "windows-1252",
  24: "windows-1256",
  25: "utf-16be",
  26: "utf-8",
  28: "big5",
  29: "gbk",
  30: "euc-kr",
};

type ByteTextDecoder = InstanceType<typeof TextDecoder>;

const ECI_DECODER_CACHE = /* @__PURE__ */ new Map<
  number,
  ByteTextDecoder | null
>();

function getEciDecoder(eci: number): ByteTextDecoder | undefined {
  const cached = ECI_DECODER_CACHE.get(eci);
  if (cached !== undefined) return cached ?? undefined;
  const encoding = ECI_ENCODINGS[eci];
  if (encoding === undefined) return undefined;
  try {
    const decoder = new TextDecoder(encoding);
    ECI_DECODER_CACHE.set(eci, decoder);
    return decoder;
  } catch {
    ECI_DECODER_CACHE.set(eci, null);
    return undefined;
  }
}

const NUMERIC_LENGTH_BITS = [10, 12, 14] as const;
const ALPHANUMERIC_LENGTH_BITS = [9, 11, 13] as const;
const BYTE_LENGTH_BITS = [8, 16, 16] as const;

interface PayloadState {
  position: number;
  data: Uint8Array;
  dataLen: number;
  bytes: Uint8Array;
  read(bits: number): number;
  views: (Uint8Array | undefined)[];
}

function createPayloadState(): PayloadState {
  const state: PayloadState = {
    position: 0,
    data: new Uint8Array(0),
    dataLen: 0,
    bytes: new Uint8Array(0),
    views: [],
    read(bits: number): number {
      const start = state.position;
      if (start + bits > state.dataLen * 8) return -1;
      const data = state.data;
      const byte = start >> 3;
      const window =
        ((data[byte] ?? 0) << 16) |
        ((data[byte + 1] ?? 0) << 8) |
        (data[byte + 2] ?? 0);
      state.position = start + bits;
      return (window >> (24 - (start & 7) - bits)) & ((1 << bits) - 1);
    },
  };
  return state;
}

function decodePayloadBits(
  state: PayloadState,
  data: Uint8Array,
  dataLen: number,
  version: number,
  deferText = false,
): Decoded | Error {
  state.position = 0;
  state.data = data;
  state.dataLen = dataLen;
  const read = state.read;
  const cls = version < 10 ? 0 : version < 27 ? 1 : 2;
  let eci = 26;
  let res = "";
  const parts: Part[] | undefined = deferText ? [] : undefined;
  while (state.position + 4 <= dataLen * 8) {
    const mode = read(4);
    if (!mode) break;
    if (mode === 7) {
      const b0 = read(8);
      if (b0 < 0) return FAIL.data;
      if ((b0 & 0x80) === 0) {
        eci = b0;
      } else {
        const len = (b0 & 0xc0) === 0x80 ? 8 : 16;
        const value = read(len);
        if (value < 0) return FAIL.data;
        eci = ((b0 & (len === 8 ? 0x3f : 0x1f)) << len) | value;
      }
      continue;
    }
    if (mode === 1) {
      let length = read(NUMERIC_LENGTH_BITS[cls]);
      if (length < 0) return FAIL.data;
      for (; length >= 3; length -= 3) {
        const value = read(10);
        if (value < 0 || value >= 1000) return FAIL.data;
        res += String(value).padStart(3, "0");
      }
      if (length) {
        const value = read(length === 2 ? 7 : 4);
        if (value < 0 || value >= 10 ** length) return FAIL.data;
        res += String(value).padStart(length, "0");
      }
    } else if (mode === 2) {
      let length = read(ALPHANUMERIC_LENGTH_BITS[cls]);
      if (length < 0) return FAIL.data;
      for (; length >= 2; length -= 2) {
        const value = read(11);
        if (value < 0 || value >= 45 * 45) return FAIL.data;
        res +=
          (ALPHANUMERIC[(value / 45) | 0] ?? "") +
          (ALPHANUMERIC[value % 45] ?? "");
      }
      if (length) {
        const value = read(6);
        if (value < 0 || value >= 45) return FAIL.data;
        res += ALPHANUMERIC[value] ?? "";
      }
    } else if (mode === 4) {
      const length = read(BYTE_LENGTH_BITS[cls]);
      if (length < 0 || state.position + 8 * length > dataLen * 8) {
        return FAIL.data;
      }
      if (parts) {
        const segment = new Uint8Array(length);
        for (let i = 0; i < length; i++) segment[i] = read(8);
        if (res) parts.push(res);
        parts.push([segment, eci]);
        res = "";
      } else {
        const decoder = getEciDecoder(eci);
        if (!decoder) return FAIL.data;
        if (state.bytes.length < dataLen) {
          state.bytes = new Uint8Array(dataLen);
          state.views.length = 0;
        }
        let view = state.views[length];
        if (view === undefined) {
          view = new Uint8Array(state.bytes.buffer, 0, length);
          state.views[length] = view;
        }
        for (let i = 0; i < length; i++) state.bytes[i] = read(8);
        res += decoder.decode(view);
      }
    } else {
      return FAIL.data;
    }
  }
  if (!parts) return res;
  if (res) parts.push(res);
  return parts;
}

function finishPayload(
  decoded: Decoded,
  textDecoder?: (bytes: Uint8Array, eci?: number) => string,
): string {
  if (typeof decoded === "string") return decoded;
  if (!textDecoder) throw new Error("text decoder");
  let res = "";
  for (const part of decoded) {
    res += typeof part === "string" ? part : textDecoder(part[0], part[1]);
  }
  return res;
}

function dist2(pts: Float64Array, a: number, b: number): number {
  const dx = (pts[a] ?? 0) - (pts[b] ?? 0);
  const dy = (pts[a + 1] ?? 0) - (pts[b + 1] ?? 0);
  return dx * dx + dy * dy;
}

function distance(first: Point, second: Point): number {
  return Math.hypot(second.x - first.x, second.y - first.y);
}

function checkVersion(m: Uint8Array, size: number): boolean {
  const ver = (size - 17) / 4;
  if (ver < 7) return true;
  let v1 = 0;
  let v2 = 0;
  for (let i = 0; i < 18; i++) {
    const x = size - 11 + (i % 3);
    const y = (i / 3) | 0;
    v1 |= (m[y * size + x] ?? 0) << i;
    v2 |= (m[x * size + y] ?? 0) << i;
  }
  const expected = versionBits(ver);
  const d1 = popcnt(expected ^ v1);
  const d2 = popcnt(expected ^ v2);
  return d1 <= 3 || d2 <= 3;
}

function squareToQuad(out: Float64Array, points: Float64Array): void {
  const x1 = points[0] ?? 0;
  const y1 = points[1] ?? 0;
  const x2 = points[2] ?? 0;
  const y2 = points[3] ?? 0;
  const x3 = points[4] ?? 0;
  const y3 = points[5] ?? 0;
  const x4 = points[6] ?? 0;
  const y4 = points[7] ?? 0;
  const dx3 = x1 - x2 + x3 - x4;
  const dy3 = y1 - y2 + y3 - y4;
  if (dx3 === 0 && dy3 === 0) {
    out[0] = x2 - x1;
    out[1] = x3 - x2;
    out[2] = x1;
    out[3] = y2 - y1;
    out[4] = y3 - y2;
    out[5] = y1;
    out[6] = 0;
    out[7] = 0;
    out[8] = 1;
    return;
  }
  const dx1 = x2 - x3;
  const dx2 = x4 - x3;
  const dy1 = y2 - y3;
  const dy2 = y4 - y3;
  const den = dx1 * dy2 - dx2 * dy1;
  const a31 = (dx3 * dy2 - dx2 * dy3) / den;
  const a32 = (dx1 * dy3 - dx3 * dy1) / den;
  out[0] = x2 - x1 + a31 * x2;
  out[1] = x4 - x1 + a32 * x4;
  out[2] = x1;
  out[3] = y2 - y1 + a31 * y2;
  out[4] = y4 - y1 + a32 * y4;
  out[5] = y1;
  out[6] = a31;
  out[7] = a32;
  out[8] = 1;
}

function adjugate(o: Float64Array, m: Float64Array): void {
  for (let i = 0; i < 9; i++) {
    const r = (i / 3) | 0;
    const c = i % 3;
    const r1 = ((c + 1) % 3) * 3;
    const r2 = ((c + 2) % 3) * 3;
    const c1 = (r + 1) % 3;
    const c2 = (r + 2) % 3;
    o[i] =
      (m[r1 + c1] ?? 0) * (m[r2 + c2] ?? 0) -
      (m[r1 + c2] ?? 0) * (m[r2 + c1] ?? 0);
  }
}

function ptMul(o: Float64Array, a: Float64Array, b: Float64Array): void {
  for (let r = 0; r < 9; r += 3) {
    const a0 = a[r] ?? 0;
    const a1 = a[r + 1] ?? 0;
    const a2 = a[r + 2] ?? 0;
    for (let c = 0; c < 3; c++) {
      o[r + c] = a0 * (b[c] ?? 0) + a1 * (b[c + 3] ?? 0) + a2 * (b[c + 6] ?? 0);
    }
  }
}

const makePattern = (): Pattern => ({ x: 0.1, y: 0.1, ms: 0.1 });

const LUMA8: InputFormat = { step: 1, bits: 8 };
const LUMA10: InputFormat = { step: 2, bits: 10 };
const LUMA12: InputFormat = { step: 2, bits: 12 };
const RGB: InputFormat = { step: 3, bits: 8 };
const RGBA: InputFormat = { step: 4, bits: 8 };

const FORMATS: Readonly<Record<DecodeFormat, InputFormat>> = {
  RGB,
  RGBA,
  RGBX: RGBA,
  BGRA: RGBA,
  BGRX: RGBA,
  I420: LUMA8,
  I420A: LUMA8,
  I422: LUMA8,
  I444: LUMA8,
  NV12: LUMA8,
  I420P10: LUMA10,
  I420P12: LUMA12,
};

function inputFormat(format: DecodeFormat): InputFormat | undefined {
  return FORMATS[format];
}

function validateOpts(opts: DecodeOpts): void {
  if (opts === null || typeof opts !== "object" || Array.isArray(opts)) {
    throw new TypeError(`"opts" expected object, got type=${typeof opts}`);
  }
  if (opts.format !== undefined && !inputFormat(opts.format)) {
    throw new TypeError(
      `invalid opts.format=${String(opts.format)} (${typeof opts.format})`,
    );
  }
  if (
    opts.effort !== undefined &&
    opts.effort !== Number.POSITIVE_INFINITY &&
    (!Number.isSafeInteger(opts.effort) || opts.effort < 1)
  ) {
    throw new TypeError(
      `invalid opts.effort=${String(opts.effort)} (${typeof opts.effort})`,
    );
  }
  if (
    opts.timeLimit !== undefined &&
    opts.timeLimit !== Number.POSITIVE_INFINITY &&
    (typeof opts.timeLimit !== "number" ||
      !Number.isFinite(opts.timeLimit) ||
      opts.timeLimit < 0)
  ) {
    throw new TypeError(
      `invalid opts.timeLimit=${String(opts.timeLimit)} (${typeof opts.timeLimit})`,
    );
  }
  if (
    opts.nativeLimit !== undefined &&
    opts.nativeLimit !== Number.POSITIVE_INFINITY &&
    (typeof opts.nativeLimit !== "number" ||
      !Number.isFinite(opts.nativeLimit) ||
      opts.nativeLimit < 0)
  ) {
    throw new TypeError(
      `invalid opts.nativeLimit=${String(opts.nativeLimit)} (${typeof opts.nativeLimit})`,
    );
  }
  for (const name of [
    "textDecoder",
    "pointsOnDetect",
    "imageOnResult",
    "imageOnBitmap",
  ] as const) {
    if (opts[name] !== undefined && typeof opts[name] !== "function") {
      throw new TypeError(
        `invalid opts.${name}=${String(opts[name])} (${typeof opts[name]})`,
      );
    }
  }
}

function validateAndNormalizeImage(
  img: ImageInput,
  named?: DecodeFormat,
  layout?: QRLayout,
  capacity?: Size,
): { format: InputFormat; bytes: Uint8Array | Uint8ClampedArray } {
  const px = validateSize(img, '"img"');
  if (
    capacity &&
    (img.width > capacity.width || img.height > capacity.height)
  ) {
    throw new RangeError(
      `"img" expected dimensions <= ${capacity.width}x${capacity.height}, got ${img.width}x${img.height}`,
    );
  }
  const raw: unknown = img.data;
  const isTyped = raw instanceof Uint8Array || raw instanceof Uint8ClampedArray;
  const isArray = Array.isArray(raw);
  if (!isTyped && !isArray) {
    throw new TypeError(
      `"img.data" expected Uint8Array, Uint8ClampedArray, or number[], got ${typeof raw}`,
    );
  }
  const dataLen = isTyped ? raw.length : raw.length;
  let format: InputFormat | undefined;
  if (named !== undefined) {
    format = inputFormat(named);
    if (!format) {
      throw new TypeError(
        `invalid opts.format=${String(named)} (${typeof named})`,
      );
    }
    if (layout) {
      const { offset, stride } = layout;
      const row = format.step * img.width;
      const end = offset + (img.height - 1) * stride + row;
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(stride) ||
        offset < 0 ||
        stride < row ||
        end > dataLen
      ) {
        throw new RangeError(
          `"img.data" expected valid offset/stride for format=${named}, got offset=${offset}, stride=${stride}, length=${dataLen}`,
        );
      }
    } else {
      const expected = format.step * px;
      const planar = format.step <= 2;
      if ((planar && dataLen < expected) || (!planar && dataLen !== expected)) {
        throw new RangeError(
          `"img.data" expected ${planar ? "at least " : ""}${expected} bytes for format=${named}, got ${dataLen}`,
        );
      }
    }
  } else if (dataLen === 3 * px) {
    format = RGB;
  } else if (dataLen === 4 * px) {
    format = RGBA;
  } else {
    throw new RangeError(
      `"img.data" expected ${3 * px} or ${4 * px} bytes without opts.format, got ${dataLen}`,
    );
  }
  const bytes = isTyped ? raw : new Uint8ClampedArray(raw);
  return { format, bytes };
}

function copyWords(
  out: Uint8Array,
  data: Uint8Array | Uint8ClampedArray,
  byteStart: number,
  n: number,
): void {
  const words = new Int32Array(data.buffer, byteStart, n);
  let i = 0;
  for (; i + 3 < n; i += 4) {
    const p = words[i] ?? 0;
    const q = words[i + 1] ?? 0;
    const r = words[i + 2] ?? 0;
    const s = words[i + 3] ?? 0;
    out[i] = ((p & 255) + ((p >>> 7) & 510) + ((p >>> 16) & 255)) >> 2;
    out[i + 1] = ((q & 255) + ((q >>> 7) & 510) + ((q >>> 16) & 255)) >> 2;
    out[i + 2] = ((r & 255) + ((r >>> 7) & 510) + ((r >>> 16) & 255)) >> 2;
    out[i + 3] = ((s & 255) + ((s >>> 7) & 510) + ((s >>> 16) & 255)) >> 2;
  }
  for (; i < n; i++) {
    const p = words[i] ?? 0;
    out[i] = ((p & 255) + ((p >>> 7) & 510) + ((p >>> 16) & 255)) >> 2;
  }
}

function copyTriples(
  out: Uint8Array,
  data: Uint8Array | Uint8ClampedArray,
  byteStart: number,
  n: number,
): void {
  const words = new Int32Array(data.buffer, byteStart, (3 * n) >> 2);
  let i = 0;
  let w = 0;
  for (; i + 3 < n; i += 4, w += 3) {
    const a = words[w] ?? 0;
    const b = words[w + 1] ?? 0;
    const c = words[w + 2] ?? 0;
    out[i] = ((a & 255) + ((a >>> 7) & 510) + ((a >>> 16) & 255)) >> 2;
    out[i + 1] = ((a >>> 24) + ((b & 255) << 1) + ((b >>> 8) & 255)) >> 2;
    out[i + 2] = (((b >>> 16) & 255) + ((b >>> 23) & 510) + (c & 255)) >> 2;
    out[i + 3] = (((c >>> 8) & 255) + ((c >>> 15) & 510) + (c >>> 24)) >> 2;
  }
  for (let src = byteStart - data.byteOffset + i * 3; i < n; i++, src += 3) {
    out[i] =
      ((data[src] ?? 0) + 2 * (data[src + 1] ?? 0) + (data[src + 2] ?? 0)) >> 2;
  }
}

function copyLuma(
  out: Uint8Array,
  maxSize: Size,
  img: ImageInput,
  named?: DecodeFormat,
  layout?: QRLayout,
): void {
  const { format, bytes: data } = validateAndNormalizeImage(
    img,
    named,
    layout,
    maxSize,
  );
  const { step, bits } = format;
  const { width, height } = img;
  const stride = layout?.stride || width * step;
  const offset = layout?.offset || 0;
  if (data === out && !offset && stride === width && step === 1) return;
  if (
    step === 4 &&
    isLE &&
    stride === width * 4 &&
    ((data.byteOffset + offset) & 3) === 0
  ) {
    copyWords(out, data, data.byteOffset + offset, width * height);
    return;
  }
  if (
    step === 3 &&
    isLE &&
    stride === width * 3 &&
    ((data.byteOffset + offset) & 3) === 0
  ) {
    copyTriples(out, data, data.byteOffset + offset, width * height);
    return;
  }
  if (step === 1 && stride === width) {
    out.set(data.subarray(offset, offset + width * height));
    return;
  }
  for (let y = 0; y < height; y++) {
    let src = offset + y * stride;
    let dst = y * width;
    if (step === 1) {
      out.set(data.subarray(src, src + width), dst);
    } else if (step === 2) {
      for (let x = 0; x < width; x++) {
        out[dst++] =
          ((data[src] ?? 0) | ((data[src + 1] ?? 0) << 8)) >>> (bits - 8);
        src += step;
      }
    } else {
      for (let x = 0; x < width; x++) {
        out[dst++] =
          ((data[src] ?? 0) +
            2 * (data[src + 1] ?? 0) +
            (data[src + 2] ?? 0)) >>
          2;
        src += step;
      }
    }
  }
}

function packQuad(
  quad: Float64Array,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
): void {
  quad[0] = x0;
  quad[1] = y0;
  quad[2] = x1;
  quad[3] = y1;
  quad[4] = x2;
  quad[5] = y2;
  quad[6] = x3;
  quad[7] = y3;
}

function bit(layer: ScannerLayer, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) return -1;
  return ((layer.bitmap[y * layer.words + (x >>> 5)] ?? 0) >>> (x & 31)) & 1;
}

function ratio(a: number, b: number, c: number, d: number, e: number): number {
  const total = a + b + c + d + e;
  if (total < 7) return 0;
  const lo = total;
  const hi = 3 * total;
  return lo < 14 * a &&
    14 * a < hi &&
    lo < 14 * b &&
    14 * b < hi &&
    hi < 14 * c &&
    14 * c < 9 * total &&
    lo < 14 * d &&
    14 * d < hi &&
    lo < 14 * e &&
    14 * e < hi
    ? total / 7
    : 0;
}

function run(
  layer: ScannerLayer,
  startX: number,
  startY: number,
  dx: number,
  dy: number,
  color: number,
  limit: number,
): number {
  let n = 0;
  let x = startX;
  let y = startY;
  if (dy) {
    if (x < 0 || x >= layer.width) return 0;
    const bitmap = layer.bitmap;
    const words = layer.words;
    const height = layer.height;
    const mask = 1 << (x & 31);
    const want = color ? mask : 0;
    let pos = y * words + (x >>> 5);
    while (
      y >= 0 &&
      y < height &&
      ((bitmap[pos] ?? 0) & mask) === want &&
      n <= limit
    ) {
      n++;
      y += dy;
      pos += dy * words;
    }
    return n;
  }
  if (y < 0 || y >= layer.height) return 0;
  const row = y * layer.words;
  while (x >= 0 && x < layer.width && n <= limit) {
    const shift = x & 31;
    const word = layer.bitmap[row + (x >>> 5)] ?? 0;
    const stops = color ? ~word : word;
    const w = dx > 0 ? stops >> shift : stops << (31 - shift);
    const span = dx > 0 ? Math.min(32 - shift, layer.width - x) : shift + 1;
    const first = !w ? 32 : dx > 0 ? 31 - Math.clz32(w & -w) : Math.clz32(w);
    const len = Math.min(first, span);
    n += len;
    x += dx * len;
    if (first < span) break;
  }
  return Math.min(n, Math.floor(limit) + 1);
}

function cross(
  layer: ScannerLayer,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
  maxMs: number,
  inverted: boolean,
  measure = false,
): number {
  const center = +!inverted;
  const side = +inverted;
  let back = run(layer, cx, cy, -dx, -dy, center, Number.POSITIVE_INFINITY);
  const forward = run(
    layer,
    cx + dx,
    cy + dy,
    dx,
    dy,
    center,
    Number.POSITIVE_INFINITY,
  );
  const r2 = back + forward;
  if (r2 < 2) return -1;
  const r1 = run(layer, cx - dx * back, cy - dy * back, -dx, -dy, side, maxMs);
  if (r1 >= r2) return -1;
  back += r1;
  const r0 = run(
    layer,
    cx - dx * back,
    cy - dy * back,
    -dx,
    -dy,
    center,
    maxMs,
  );
  if (r0 >= r2) return -1;
  back += r0;
  const start = (dx ? cx : cy) - back;
  let ahead = 1 + forward;
  const r3 = run(layer, cx + dx * ahead, cy + dy * ahead, dx, dy, side, maxMs);
  if (r3 >= r2) return -1;
  ahead += r3;
  const r4 = run(
    layer,
    cx + dx * ahead,
    cy + dy * ahead,
    dx,
    dy,
    center,
    maxMs,
  );
  if (!ratio(r0, r1, r2, r3, r4)) return -1;
  return measure ? (r0 + r1 + r2 + r3 + r4) / 7 : start + 1 + r0 + r1 + r2 / 2;
}

function vertical(
  layer: ScannerLayer,
  pattern: Pattern,
  inverted: boolean,
  measure = false,
): number {
  const limit = 3 * pattern.ms;
  return cross(
    layer,
    Math.round(pattern.x),
    Math.round(pattern.y),
    0,
    1,
    limit,
    inverted,
    measure,
  );
}

function refinePattern(
  layer: ScannerLayer,
  pattern: Pattern,
  inverted: boolean,
): number {
  const y = vertical(layer, pattern, inverted);
  if (y < 0) return -1;
  const limit = 3 * pattern.ms;
  const x = cross(
    layer,
    Math.round(pattern.x),
    Math.round(y),
    1,
    0,
    limit,
    inverted,
  );
  if (x < 0) return -1;
  const movement = Math.abs(x - pattern.x) + Math.abs(y - pattern.y);
  pattern.x = x;
  pattern.y = y;
  return movement;
}

function refineTriple(layer: ScannerLayer, triple: ScannerTriple): boolean {
  const tl = refinePattern(layer, triple.tl, triple.inverted);
  if (tl < 0) return false;
  const tr = refinePattern(layer, triple.tr, triple.inverted);
  if (tr < 0) return false;
  const bl = refinePattern(layer, triple.bl, triple.inverted);
  return bl >= 0 && tl + tr + bl > 0;
}

function fitPattern(
  layer: ScannerLayer,
  pattern: Pattern,
  inverted: boolean,
): void {
  const luma = layer.luma;
  const fitAxis = (axis: number): number => {
    const center = axis ? pattern.y : pattern.x;
    const other = axis ? pattern.x : pattern.y;
    const radius = Math.ceil(pattern.ms);
    const lo = Math.round(center) - radius;
    const hi = Math.round(center) + radius;
    let best = center;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let candidate = lo; candidate <= hi; candidate++) {
      for (let scale = 5; scale <= 15; scale += 2) {
        const pitch = (pattern.ms * scale) / 10;
        const crossRadius = Math.round(pitch / 2);
        const side = Math.ceil(3.5 * pitch);
        let dark = 0;
        let darkCount = 0;
        let light = 0;
        let lightCount = 0;
        for (let along = -side; along <= side; along++) {
          const mod = Math.abs(along / pitch);
          const expectedDark = mod < 1.5 || mod >= 2.5;
          for (let across = -crossRadius; across <= crossRadius; across++) {
            const x = Math.round(axis ? other + across : candidate + along);
            const y = Math.round(axis ? candidate + along : other + across);
            if (x < 0 || y < 0 || x >= layer.width || y >= layer.height) {
              continue;
            }
            const value = luma[y * layer.width + x] ?? 0;
            if (expectedDark) {
              dark += value;
              darkCount++;
            } else {
              light += value;
              lightCount++;
            }
          }
        }
        let score = light / lightCount - dark / darkCount;
        if (inverted) score = -score;
        if (score > bestScore) {
          best = candidate;
          bestScore = score;
        }
      }
    }
    return best;
  };
  pattern.x = fitAxis(0);
  pattern.y = fitAxis(1);
}

function mapPoint(map: Float64Array, x: number, y: number): Point {
  const den = (map[6] ?? 0) * x + (map[7] ?? 0) * y + (map[8] ?? 0);
  return {
    x: ((map[0] ?? 0) * x + (map[1] ?? 0) * y + (map[2] ?? 0)) / den,
    y: ((map[3] ?? 0) * x + (map[4] ?? 0) * y + (map[5] ?? 0)) / den,
  };
}

function crossPitch(
  layer: ScannerLayer,
  pattern: Pattern,
  inverted: boolean,
): number {
  const pitch = vertical(layer, pattern, inverted, true);
  return Math.max(pitch, 0);
}

function finderPitch(layer: ScannerLayer, pattern: Pattern): number {
  const vert = crossPitch(layer, pattern, false);
  return vert ? Math.sqrt(pattern.ms * vert) : 0;
}

function edgePitch(
  layer: ScannerLayer,
  first: Pattern,
  second: Pattern,
  inverted: boolean,
): number {
  const dx = second.x - first.x;
  const dy = second.y - first.y;
  const length = distance(first, second);
  if (!length) return 0;
  const pitch = (pattern: Pattern): number => {
    const vert = crossPitch(layer, pattern, inverted);
    if (!vert) return 0;
    return Math.sqrt(
      ((dx / length) * pattern.ms) ** 2 + ((dy / length) * vert) ** 2,
    );
  };
  const firstPitch = pitch(first);
  const secondPitch = pitch(second);
  return firstPitch && secondPitch ? (firstPitch + secondPitch) / 2 : 0;
}

function growFinders(layer: ScannerLayer): Float64Array {
  const centers = Math.ceil(layer.width / 7) * Math.ceil(layer.height / 7);
  const count = layer.inverted.length;
  if (count >= centers) {
    throw new Error(
      `finder storage exhausted at ${layer.width}x${layer.height}`,
    );
  }
  const records = Math.min(centers, count * 2);
  const patterns = new Float64Array(records * 4);
  patterns.set(layer.patterns);
  const inverted = new Uint8Array(records);
  inverted.set(layer.inverted);
  layer.patterns = patterns;
  layer.inverted = inverted;
  return patterns;
}

function copyPattern(layer: ScannerLayer, index: number, out: Pattern): void {
  const pos = index * 4;
  out.x = layer.patterns[pos] ?? 0;
  out.y = layer.patterns[pos + 1] ?? 0;
  out.ms = layer.patterns[pos + 2] ?? 0;
}

function swapSet(layer: ScannerLayer, a: number, b: number): void {
  const sets = layer.sets;
  const ap = a * 5;
  const bp = b * 5;
  for (let i = 0; i < 5; i++) {
    const value = sets[ap + i] ?? 0;
    sets[ap + i] = sets[bp + i] ?? 0;
    sets[bp + i] = value;
  }
}

function siftDown(layer: ScannerLayer, end: number): void {
  const sets = layer.sets;
  for (let index = 0; ; ) {
    const left = index * 2 + 1;
    if (left >= end) return;
    const right = left + 1;
    const child =
      right < end && (sets[right * 5] ?? 0) > (sets[left * 5] ?? 0)
        ? right
        : left;
    if ((sets[index * 5] ?? 0) >= (sets[child * 5] ?? 0)) return;
    swapSet(layer, index, child);
    index = child;
  }
}

function evalLow(
  poly: Uint8Array,
  offset: number,
  length: number,
  x: number,
): number {
  let value = 0;
  for (let i = length - 1; i >= 0; i--) {
    value = mul(value, x) ^ (poly[offset + i] ?? 0);
  }
  return value;
}

const scanRows = {
  resize(
    src: Uint8Array,
    dst: Uint8Array,
    width: number,
    dstWidth: number,
    from: number,
    to: number,
  ): void {
    if (
      isLE &&
      (width & 3) === 0 &&
      (dstWidth & 1) === 0 &&
      (src.byteOffset & 3) === 0
    ) {
      const words = new Int32Array(
        src.buffer,
        src.byteOffset,
        (width * (to << 1)) >> 2,
      );
      const wordsPerRow = width >> 2;
      const pairs = dstWidth >> 1;
      for (let y = from; y < to; y++) {
        const w0 = (y << 1) * wordsPerRow;
        const w1 = w0 + wordsPerRow;
        let dstPos = y * dstWidth;
        for (let k = 0; k < pairs; k++) {
          const a = words[w0 + k] ?? 0;
          const b = words[w1 + k] ?? 0;
          const sum =
            (a & 0x00ff00ff) +
            (b & 0x00ff00ff) +
            ((a >>> 8) & 0x00ff00ff) +
            ((b >>> 8) & 0x00ff00ff);
          dst[dstPos] = ((sum & 0xffff) + 2) >> 2;
          dst[dstPos + 1] = ((sum >>> 16) + 2) >> 2;
          dstPos += 2;
        }
      }
      return;
    }
    for (let y = from; y < to; y++) {
      let srcPos = (y << 1) * width;
      let dstPos = y * dstWidth;
      for (let x = 0; x < dstWidth; x++) {
        dst[dstPos++] =
          ((src[srcPos] ?? 0) +
            (src[srcPos + 1] ?? 0) +
            (src[srcPos + width] ?? 0) +
            (src[srcPos + width + 1] ?? 0) +
            2) >>
          2;
        srcPos += 2;
      }
    }
  },

  blocks(layer: ScannerLayer, from: number, to: number): void {
    const brightness = layer.luma;
    const block = 8;
    const bWidth = layer.blockWidth;
    const maxY = layer.height - block;
    const maxX = layer.width - block;
    const blocks = layer.blocks;
    for (let y = from; y < to; y++) {
      const yPos = cap(y * block, 0, maxY);
      for (let x = 0; x < bWidth; x++) {
        const xPos = cap(x * block, 0, maxX);
        let sum = 0;
        let min = 0xff;
        let max = 0;
        let pos = yPos * layer.width + xPos;
        for (let yy = 0; yy < block; yy++) {
          const p0 = brightness[pos] ?? 0;
          const p1 = brightness[pos + 1] ?? 0;
          const p2 = brightness[pos + 2] ?? 0;
          const p3 = brightness[pos + 3] ?? 0;
          const p4 = brightness[pos + 4] ?? 0;
          const p5 = brightness[pos + 5] ?? 0;
          const p6 = brightness[pos + 6] ?? 0;
          const p7 = brightness[pos + 7] ?? 0;
          sum += p0 + p1 + p2 + p3 + p4 + p5 + p6 + p7;
          if (p0 < min) min = p0;
          if (p1 < min) min = p1;
          if (p2 < min) min = p2;
          if (p3 < min) min = p3;
          if (p4 < min) min = p4;
          if (p5 < min) min = p5;
          if (p6 < min) min = p6;
          if (p7 < min) min = p7;
          if (p0 > max) max = p0;
          if (p1 > max) max = p1;
          if (p2 > max) max = p2;
          if (p3 > max) max = p3;
          if (p4 > max) max = p4;
          if (p5 > max) max = p5;
          if (p6 > max) max = p6;
          if (p7 > max) max = p7;
          pos += layer.width;
        }
        let average = Math.floor(sum / block ** 2);
        if (max - min <= 24) {
          average = min / 2;
          if (y > 0 && x > 0) {
            const top = blocks[(y - 1) * bWidth + x] ?? 0;
            const left = blocks[y * bWidth + x - 1] ?? 0;
            const topLeft = blocks[(y - 1) * bWidth + x - 1] ?? 0;
            const previous = (2 * top + left + topLeft) / 4;
            if (min < previous) average = previous;
          }
        }
        blocks[bWidth * y + x] = average >>> 0;
      }
    }
  },

  bitmap(layer: ScannerLayer, from: number, to: number): void {
    const brightness = layer.luma;
    const block = 8;
    const bWidth = layer.blockWidth;
    const bHeight = layer.blockHeight;
    const maxY = layer.height - block;
    const maxX = layer.width - block;
    const blocks = layer.blocks;
    const lumaWords = (layer.width & 3) === 0 ? layer.lumaWords : undefined;
    const colSum = (base: number): number =>
      (blocks[base] ?? 0) +
      (blocks[base + bWidth] ?? 0) +
      (blocks[base + 2 * bWidth] ?? 0) +
      (blocks[base + 3 * bWidth] ?? 0) +
      (blocks[base + 4 * bWidth] ?? 0);
    for (let y = from; y < to; y++) {
      const yPos = cap(y * block, 0, maxY);
      const top = cap(y, 2, bHeight - 3);
      const row = bWidth * (top - 2);
      let c0 = colSum(row);
      let c1 = colSum(row + 1);
      let c2 = colSum(row + 2);
      let c3 = colSum(row + 3);
      let c4 = colSum(row + 4);
      let sum = c0 + c1 + c2 + c3 + c4;
      for (let x = 0; x < bWidth; x++) {
        const xPos = cap(x * block, 0, maxX);
        if (x > 2 && x <= bWidth - 3) {
          c0 = c1;
          c1 = c2;
          c2 = c3;
          c3 = c4;
          c4 = colSum(row + x + 2);
          sum = c0 + c1 + c2 + c3 + c4;
        }
        const average = sum / 25;
        const cut = Math.floor(average);
        layer.cuts[y * bWidth + x] = cut;
        let pos = yPos * layer.width + xPos;
        const shift = xPos & 31;
        let word = yPos * layer.words + (xPos >>> 5);
        const lowMask = 0xff << shift;
        const swar = lumaWords !== undefined && (pos & 3) === 0 && cut >= 0;
        const lanes = ((cut + 256) << 16) | (cut + 256);
        for (let yy = 0; yy < block; yy++) {
          let value = 0;
          if (swar) {
            const w0 = lumaWords[pos >> 2] ?? 0;
            const w1 = lumaWords[(pos >> 2) + 1] ?? 0;
            const a = lanes - (w0 & 0x00ff00ff);
            const b = lanes - ((w0 >>> 8) & 0x00ff00ff);
            const c = lanes - (w1 & 0x00ff00ff);
            const d = lanes - ((w1 >>> 8) & 0x00ff00ff);
            value =
              ((a >>> 8) & 1) |
              ((b >>> 7) & 2) |
              ((a >>> 22) & 4) |
              ((b >>> 21) & 8) |
              ((c >>> 4) & 16) |
              ((d >>> 3) & 32) |
              ((c >>> 18) & 64) |
              ((d >>> 17) & 128);
          } else {
            for (let xx = 0; xx < block; xx++) {
              value |= +((brightness[pos + xx] ?? 0) <= average) << xx;
            }
          }
          layer.bitmap[word] =
            ((layer.bitmap[word] ?? 0) & ~lowMask) | (value << shift);
          if (shift > 24) {
            const highMask = (1 << (shift - 24)) - 1;
            layer.bitmap[word + 1] =
              ((layer.bitmap[word + 1] ?? 0) & ~highMask) |
              (value >>> (32 - shift));
          }
          pos += layer.width;
          word += layer.words;
        }
      }
    }
  },

  find(layer: ScannerLayer, from: number, to: number): void {
    const width = layer.width;
    const words = layer.words;
    const bitmap = layer.bitmap;
    for (let y = from; y < to; y += 2) {
      let r0 = 0;
      let r1 = 0;
      let r2 = 0;
      let r3 = 0;
      let r4 = 0;
      let runs = 0;
      let at = y * words;
      let word = bitmap[at] ?? 0;
      let shift = 0;
      let previous = (word & 1) === 1;
      for (let x = 0; x < width; ) {
        let length = 0;
        for (;;) {
          const stops = previous ? ~word : word;
          const w = stops >> shift;
          const span = Math.min(32 - shift, width - x);
          const first = !w ? 32 : 31 - Math.clz32(w & -w);
          const len = Math.min(first, span);
          length += len;
          x += len;
          shift += len;
          if (first < span || x >= width) break;
          at += 1;
          word = bitmap[at] ?? 0;
          shift = 0;
        }
        r0 = r1;
        r1 = r2;
        r2 = r3;
        r3 = r4;
        r4 = length;
        runs++;
        const black = previous;
        previous = !previous;
        if ((runs | 0) < 5 || r2 <= r1 || r2 <= r3) continue;
        const inverted = !black;
        const ms = ratio(r0, r1, r2, r3, r4);
        if (!ms) continue;
        const start = (x | 0) - r0 - r1 - r2 - r3 - r4;
        const cx = Math.round(start + r0 + r1 + r2 / 2);
        const limit = ms * 3;
        const cy = cross(layer, cx, y | 0, 0, 1, limit, inverted);
        if (cy < 0) continue;
        const refinedX = cross(
          layer,
          cx,
          Math.round(cy),
          1,
          0,
          limit,
          inverted,
        );
        if (refinedX < 0) continue;
        let patterns = layer.patterns;
        const polarity = +inverted;
        let merged = false;
        for (let i = 0; i < layer.patternCount; i++) {
          const pos = i * 4;
          const px = patterns[pos] ?? 0;
          const py = patterns[pos + 1] ?? 0;
          const pms = patterns[pos + 2] ?? 0;
          const pcount = patterns[pos + 3] ?? 0;
          if (
            ((layer.inverted[i] ?? 0) & 1) !== polarity ||
            Math.abs(px - refinedX) >= 2 * ms ||
            Math.abs(py - cy) >= 2 * ms
          ) {
            continue;
          }
          const count = pcount + 1;
          patterns[pos] = (px * pcount + refinedX) / count;
          patterns[pos + 1] = (py * pcount + cy) / count;
          patterns[pos + 2] = (pms * pcount + ms) / count;
          patterns[pos + 3] = count;
          merged = true;
          break;
        }
        if (merged) continue;
        const index = layer.patternCount++;
        const pos = index * 4;
        if (pos + 3 >= patterns.length) patterns = growFinders(layer);
        patterns[pos] = refinedX;
        patterns[pos + 1] = cy;
        patterns[pos + 2] = ms;
        patterns[pos + 3] = 1;
        layer.inverted[index] = polarity;
      }
    }
  },
};

function retainRetrySet(
  layer: ScannerLayer,
  score: number,
  inverted: boolean,
  i0: number,
  i1: number,
  i2: number,
): void {
  const sets = layer.sets;
  let heapIdx = layer.setCount;
  if (heapIdx < 256) {
    layer.setCount++;
  } else {
    if (score >= (sets[0] ?? 0)) return;
    heapIdx = 0;
  }
  const pos = heapIdx * 5;
  sets[pos] = score;
  sets[pos + 1] = +inverted;
  sets[pos + 2] = i0;
  sets[pos + 3] = i1;
  sets[pos + 4] = i2;
  while (heapIdx) {
    const parent = (heapIdx - 1) >> 1;
    if ((sets[parent * 5] ?? 0) >= (sets[heapIdx * 5] ?? 0)) return;
    swapSet(layer, parent, heapIdx);
    heapIdx = parent;
  }
  siftDown(layer, layer.setCount);
}

function snapSize(estimate: number): number {
  return (Math.round((estimate - 17) / 4) * 4 + 17) | 0;
}

type DecodeWalk<T> = Generator<void, T, number>;

function runDecode<T>(walk: DecodeWalk<T>): T {
  let step = walk.next();
  while (!step.done) step = walk.next(0);
  return step.value;
}

function nextTick(): Promise<void> {
  const host = globalThis as typeof globalThis & {
    scheduler?: { yield?: () => Promise<void> };
  };
  if (typeof host.scheduler?.yield === "function") {
    return host.scheduler.yield();
  }
  return new Promise((resolve) => {
    globalThis.setTimeout(resolve, 0);
  });
}

async function runDecodeAsync(
  walk: DecodeWalk<DecodeResult[]>,
  timeLimit: number,
): Promise<DecodeResult[]> {
  const tick = Math.min(timeLimit, 8);
  let started = Date.now();
  try {
    let step = walk.next();
    for (;;) {
      if (step.done) return step.value;
      let waited = 0;
      if (Date.now() - started >= tick) {
        const waiting = Date.now();
        await nextTick();
        waited = Date.now() - waiting;
        started = Date.now();
      }
      step = walk.next(waited);
    }
  } catch (error) {
    walk.return([]);
    throw error;
  }
}

/**
 * Reusable QR scanner with preallocated multi-scale luma/bitmap arenas.
 */
export class QRScanner {
  readonly layers: QRLayer[];
  readonly opts: Readonly<QRScannerOpts>;
  width: number;
  height: number;
  luma: Uint8Array;
  private readonly scannerLayers: ScannerLayer[];
  private grid = new Uint8Array(0);
  private tmp8 = new Uint8Array(0);
  private codewords = new Uint8Array(0);
  private readonly tmp32 = new Uint32Array(4 * 16 * 3 + 16);
  private readonly tmp64 = new Float64Array(7 * 7 * 2 + (7 * 7 - 3) * 4);
  private readonly remainder = new Int32Array(8);
  private readonly payload = createPayloadState();
  private readonly image: Luma;
  private readonly input: Image;
  private inFlight = false;
  private staged = false;
  private resized = false;
  private readonly triple: ScannerTriple = {
    tl: makePattern(),
    tr: makePattern(),
    bl: makePattern(),
    inverted: false,
    tlIndex: 0,
    trIndex: 0,
    blIndex: 0,
  };
  private blocked = 0;
  private readonly effort: number;
  private readonly timeLimit: number;
  /** Native-layer search gate (see DecodeOpts.nativeLimit); settable between frames. */
  nativeLimit: number;
  private retryStart = 0;
  private retries = 0;
  private points?: FinderPoints;
  private readonly map = new Float64Array(9);
  private readonly from = new Float64Array(9);
  private readonly to = new Float64Array(9);
  private readonly alignPoint: Point = { x: 0.1, y: 0.1 };
  private readonly finePlane: Plane = {
    d: new Uint8Array(0),
    cut: new Int16Array(0),
    W: 0,
    H: 0,
    bw: 0,
    sh: 0,
  };
  private invertedProjection = false;
  private decodedSize = 0;

  private beginOperation(): void {
    if (this.inFlight) throw new Error("scanner operation already in flight");
    this.inFlight = true;
  }

  private endOperation(): void {
    this.inFlight = false;
  }

  constructor(init: QRScannerOpts) {
    validateOpts(init);
    const maxPixels = validateSize(init.maxSize, '"maxSize"');
    const maxSize = Object.freeze({ ...init.maxSize });
    const stride = init.stride === undefined ? 1 : init.stride;
    if (!Number.isSafeInteger(stride) || stride < 1) {
      throw new RangeError(
        `"stride" expected positive safe integer, got ${stride}`,
      );
    }
    const bytes = maxPixels * stride;
    if (!Number.isSafeInteger(bytes) || bytes > MAX_ARENA_BYTES) {
      throw new RangeError(
        `input arena expected <= ${MAX_ARENA_BYTES} bytes, got ${maxPixels}*${stride}`,
      );
    }
    this.effort = init.effort === undefined ? 1 : init.effort;
    this.timeLimit = init.timeLimit === undefined ? 1000 / 60 : init.timeLimit;
    this.nativeLimit =
      init.nativeLimit === undefined
        ? Number.POSITIVE_INFINITY
        : init.nativeLimit;
    this.opts = Object.freeze({
      ...init,
      effort: this.effort,
      maxSize,
      timeLimit: this.timeLimit,
    });
    this.width = 0;
    this.height = 0;
    this.luma = new Uint8Array(bytes);
    this.image = { data: this.luma, height: 0, width: 0 };
    this.input = { data: this.luma, height: 0, width: 0 };
    const layers: ScannerLayer[] = [];
    let width = maxSize.width;
    let height = maxSize.height;
    for (let i = 0; i < 4; i++) {
      if (i && Math.min(width, height) < 64) break;
      const blockWidth = Math.ceil(width / 8);
      const blockHeight = Math.ceil(height / 8);
      const centers = Math.min(
        64,
        Math.ceil(width / 7) * Math.ceil(height / 7),
      );
      const luma = i ? new Uint8Array(width * height) : this.luma;
      const blocks = new Uint8Array(blockWidth * blockHeight);
      const cuts = new Int16Array(blockWidth * blockHeight);
      const fine = i ? { luma: this.image, r: i } : undefined;
      layers.push({
        bitmap: new Int32Array(Math.ceil(width / 32) * height),
        blockHeight: 0,
        blockWidth: 0,
        blocks,
        cuts,
        height: 0,
        luma,
        lumaWords: isLE
          ? new Int32Array(luma.buffer, luma.byteOffset, luma.length >> 2)
          : undefined,
        patternCount: 0,
        patterns: new Float64Array(centers * 4),
        used: false,
        width: 0,
        words: 0,
        plane: {
          d: luma,
          cut: cuts,
          W: width,
          H: height,
          bw: Math.ceil(width / 8),
          sh: Math.log2(8),
        },
        context: {
          opts: this.opts,
          scale: 1 << i,
          ox: 0,
          oy: 0,
          fine,
        },
        search: false,
        found: false,
        inverted: new Uint8Array(centers),
        setCount: 0,
        setCursor: 0,
        sets: new Float64Array(256 * 5),
        setsReady: false,
        pickSum: -1,
        pickLo: 0,
        pickHi: 0,
      });
      width >>= 1;
      height >>= 1;
    }
    this.scannerLayers = layers;
    this.layers = layers;
  }

  protected decodePayload(
    data: Uint8Array,
    dataLen: number,
    version: number,
  ): DecodeResult {
    const decoded = decodePayloadBits(
      this.payload,
      data,
      dataLen,
      version,
      Boolean(this.opts.textDecoder),
    );
    return decoded instanceof Error
      ? decoded
      : finishPayload(decoded, this.opts.textDecoder);
  }

  private mapQuad(out: Float64Array): void {
    squareToQuad(out, this.to);
    squareToQuad(this.to, this.from);
    adjugate(this.from, this.to);
    ptMul(out, out, this.from);
  }

  private mapFinderQuad(
    out: Float64Array,
    size: number,
    t: Triple,
    brX: number,
    brY: number,
  ): void {
    const c = 3.5;
    packQuad(this.from, c, c, size - c, c, size - 6.5, size - 6.5, c, size - c);
    packQuad(this.to, t.tl.x, t.tl.y, t.tr.x, t.tr.y, brX, brY, t.bl.x, t.bl.y);
    this.mapQuad(out);
  }

  private reserve(size: number): void {
    if (this.grid.length >= size * size) return;
    this.grid = new Uint8Array(size * size);
    this.tmp8 = new Uint8Array(size * size);
    const total = BYTES[(size - 17) / 4 - 1] ?? 0;
    this.codewords = new Uint8Array(total);
  }

  private setAlignments(ver: number): number {
    if (ver === 1) return 0;
    const last = 17 + 4 * ver - 7;
    const count = Math.ceil((last - 6) / 28);
    let interval = Math.floor((last - 6) / count);
    if (interval & 1) interval++;
    else if (((last - 6) % count) * 2 >= count) interval += 2;
    const positions = this.tmp8;
    positions[0] = 6;
    for (let i = 1; i < count; i++)
      positions[i] = last - (count - i) * interval;
    positions[count] = last;
    return count + 1;
  }

  /** Convert one source image into the preallocated native luma layer. */
  addImage(
    img: ImageInput,
    format: DecodeFormat | undefined = this.opts.format,
  ): void {
    this.beginOperation();
    try {
      copyLuma(this.luma, this.opts.maxSize, img, format);
      this.stage(img);
    } finally {
      this.endOperation();
    }
  }

  private stage({ width, height }: Size): void {
    this.width = width;
    this.image.width = width;
    this.height = height;
    this.image.height = height;
    let aw = width;
    let ah = height;
    for (let i = 0; i < this.scannerLayers.length; i++) {
      const layer = this.scannerLayers[i];
      if (layer === undefined) continue;
      const used = !i || Math.min(aw, ah) >= 64;
      layer.used = used;
      layer.search =
        used &&
        (i > 0 ||
          Math.min(aw, ah) <= this.nativeLimit ||
          Math.min(aw, ah) < 128);
      layer.width = used ? aw : 0;
      layer.height = used ? ah : 0;
      layer.words = used ? Math.ceil(aw / 32) : 0;
      layer.blockWidth = used ? Math.ceil(aw / 8) : 0;
      layer.blockHeight = used ? Math.ceil(ah / 8) : 0;
      layer.patternCount = 0;
      layer.plane.W = layer.width;
      layer.plane.H = layer.height;
      layer.plane.bw = layer.blockWidth;
      layer.context.ox = 0;
      layer.context.oy = 0;
      layer.found = false;
      layer.setCount = 0;
      layer.setCursor = 0;
      layer.setsReady = false;
      layer.pickSum = -1;
      aw >>= 1;
      ah >>= 1;
    }
    this.staged = true;
    this.resized = false;
    this.blocked = 0;
    this.retryStart = 0;
    this.retries = 0;
  }

  clean(): void {
    this.beginOperation();
    try {
      this.payload.position = 0;
      this.payload.bytes.fill(0);
      this.luma.fill(0);
      this.grid.fill(0);
      this.tmp8.fill(0);
      this.codewords.fill(0);
      this.tmp32.fill(0);
      this.tmp64.fill(0);
      this.remainder.fill(0);
      this.map.fill(0);
      this.from.fill(0);
      this.to.fill(0);
      for (const layer of this.scannerLayers) {
        layer.bitmap.fill(0);
        layer.blocks.fill(0);
        layer.cuts.fill(0);
        layer.patterns.fill(0);
        layer.inverted.fill(0);
        layer.sets.fill(0);
        if (layer.luma !== this.luma) layer.luma.fill(0);
        layer.blockHeight = 0;
        layer.blockWidth = 0;
        layer.height = 0;
        layer.width = 0;
        layer.words = 0;
        layer.patternCount = 0;
        layer.setCount = 0;
        layer.setCursor = 0;
        layer.used = false;
        layer.search = false;
        layer.found = false;
        layer.setsReady = false;
      }
      this.width = 0;
      this.image.width = 0;
      this.height = 0;
      this.image.height = 0;
      this.staged = false;
      this.resized = false;
      this.blocked = 0;
      this.points = undefined;
    } finally {
      this.endOperation();
    }
  }

  /** Process pixels that an integration wrote directly into {@link luma}. */
  processImage(
    size: Size,
    format: DecodeFormat = "I420",
    layout: QRLayout = {
      offset: 0,
      stride: size.width * (inputFormat(format)?.step || 0),
    },
  ): void {
    this.beginOperation();
    try {
      this.input.width = size.width;
      this.input.height = size.height;
      copyLuma(this.luma, this.opts.maxSize, this.input, format, layout);
      this.stage(size);
    } finally {
      this.endOperation();
    }
  }

  private read(s: Plane, map: Float64Array, mx: number, my: number): number {
    const point = mapPoint(map, mx, my);
    const px = Math.floor(point.x);
    const py = Math.floor(point.y);
    if (px < 0 || py < 0 || px >= s.W || py >= s.H) return 0;
    const dark =
      (s.d[py * s.W + px] ?? 0) <=
      (s.cut[(py >> s.sh) * s.bw + (px >> s.sh)] ?? 0);
    return dark !== this.invertedProjection ? 1 : 0;
  }

  private perspective(t: Triple, p0: number, p1: number, p2: number): boolean {
    const { tl, tr, bl } = t;
    const wx = Math.cbrt(p0 / p1) ** 2;
    const wy = Math.cbrt(p0 / p2) ** 2;
    const cornerDen = wx + wy - 1;
    if (!cornerDen) return false;
    const brX = (wx * tr.x + wy * bl.x - tl.x) / cornerDen;
    const brY = (wx * tr.y + wy * bl.y - tl.y) / cornerDen;
    const dx3 = tl.x - tr.x + brX - bl.x;
    const dy3 = tl.y - tr.y + brY - bl.y;
    if (
      (dx3 || dy3) &&
      !((tr.x - brX) * (bl.y - brY) - (bl.x - brX) * (tr.y - brY))
    ) {
      return false;
    }
    packQuad(this.to, tl.x, tl.y, tr.x, tr.y, brX, brY, bl.x, bl.y);
    squareToQuad(this.map, this.to);
    return true;
  }

  private searchAlign(
    s: Plane,
    map: Float64Array,
    scale: number,
    side: number,
    bx: number,
    by: number,
    stepMul: number,
    tie: boolean,
  ): boolean {
    let bestX = 0;
    let bestY = 0;
    let bestErrors = tie ? Number.POSITIVE_INFINITY : 6;
    for (let sy = -3; sy <= 3; sy++) {
      for (let sx = -3; sx <= 3; sx++) {
        const dx = sx * stepMul;
        const dy = sy * stepMul;
        const errCap = bestErrors + +tie;
        let errors = 0;
        for (let y = -2; y <= 2 && errors < errCap; y++) {
          for (let x = -2; x <= 2; x++) {
            const dark = Boolean(
              this.read(
                s,
                map,
                scale + (bx + dx + x) / side,
                scale + (by + dy + y) / side,
              ),
            );
            const edge = Math.abs(x) === 2 || Math.abs(y) === 2;
            if (dark !== (edge || (x === 0 && y === 0)) && ++errors >= errCap) {
              break;
            }
          }
        }
        if (errors > bestErrors || (!tie && errors === bestErrors)) continue;
        if (
          errors === bestErrors &&
          dx * dx + dy * dy >= bestX * bestX + bestY * bestY
        ) {
          continue;
        }
        bestX = dx;
        bestY = dy;
        bestErrors = errors;
      }
    }
    if (bestErrors > 5) return false;
    const p = mapPoint(
      map,
      scale + (bx + bestX) / side,
      scale + (by + bestY) / side,
    );
    this.alignPoint.x = p.x;
    this.alignPoint.y = p.y;
    return true;
  }

  private excluded(layer: ScannerLayer, index: number): boolean {
    if (!this.blocked) return false;
    const scale = layer.context.scale;
    const offset = (scale - 1) / 2;
    const pos = 4 * index;
    const x = scale * (layer.patterns[pos] ?? 0) + offset;
    const y = scale * (layer.patterns[pos + 1] ?? 0) + offset;
    for (const source of this.scannerLayers) {
      if (!source.found) continue;
      const sourceScale = source.context.scale;
      const sourceOffset = (sourceScale - 1) / 2;
      const s = source.patterns;
      for (let i = 0; i < source.patternCount; i++) {
        const state = source.inverted[i] ?? 0;
        if (!(state & 2) || !(state & 4)) continue;
        const tl = 4 * i;
        const tr = 4 * (s[tl + 2] ?? 0);
        const bl = 4 * (s[tl + 3] ?? 0);
        const ux = sourceScale * ((s[tr] ?? 0) - (s[tl] ?? 0));
        const uy = sourceScale * ((s[tr + 1] ?? 0) - (s[tl + 1] ?? 0));
        const vx = sourceScale * ((s[bl] ?? 0) - (s[tl] ?? 0));
        const vy = sourceScale * ((s[bl + 1] ?? 0) - (s[tl + 1] ?? 0));
        const determinant = ux * vy - uy * vx;
        const dx = x - (sourceScale * (s[tl] ?? 0) + sourceOffset);
        const dy = y - (sourceScale * (s[tl + 1] ?? 0) + sourceOffset);
        const across = (dx * vy - dy * vx) / determinant;
        const down = (dy * ux - dx * uy) / determinant;
        const padding = s[tr + 2] ?? 0;
        if (
          across >= -padding &&
          across <= 1 + padding &&
          down >= -padding &&
          down <= 1 + padding
        ) {
          return true;
        }
      }
    }
    return false;
  }

  private exclude(layer: ScannerLayer): void {
    for (let i = 0; i < layer.patternCount; i++) {
      if ((layer.inverted[i] ?? 0) & 2 || !this.excluded(layer, i)) continue;
      layer.inverted[i] = (layer.inverted[i] ?? 0) | 2;
      this.blocked++;
    }
  }

  private retain(
    index: number,
    rank: number,
    count: number,
    capacity: number,
    offset = 0,
  ): number {
    const ranks = this.tmp64;
    if (count < capacity) {
      this.tmp32[count] = index;
      ranks[offset + count] = rank;
      return count + 1;
    }
    let worst = 0;
    for (let i = 1; i < count; i++) {
      if ((ranks[offset + worst] ?? 0) < (ranks[offset + i] ?? 0)) worst = i;
    }
    if (rank >= (ranks[offset + worst] ?? 0)) return count;
    this.tmp32[worst] = index;
    ranks[offset + worst] = rank;
    return count;
  }

  private makeTriple(
    layer: ScannerLayer,
    i0: number,
    i1: number,
    i2: number,
  ): ScannerTriple {
    const pts = layer.patterns;
    const p0 = i0 * 4;
    const p1 = i1 * 4;
    const p2 = i2 * 4;
    const d01 = dist2(pts, p0, p1);
    const d12 = dist2(pts, p1, p2);
    const d02 = dist2(pts, p0, p2);
    let tl = i2;
    let bl = i0;
    let tr = i1;
    if (d12 >= d01 && d12 >= d02) {
      tl = i0;
      bl = i1;
      tr = i2;
    } else if (d02 >= d12 && d02 >= d01) {
      tl = i1;
      bl = i0;
      tr = i2;
    }
    copyPattern(layer, tl, this.triple.tl);
    copyPattern(layer, bl, this.triple.bl);
    copyPattern(layer, tr, this.triple.tr);
    const { tl: topLeft, tr: topRight, bl: bottomLeft } = this.triple;
    if (
      (topRight.x - topLeft.x) * (bottomLeft.y - topLeft.y) -
        (topRight.y - topLeft.y) * (bottomLeft.x - topLeft.x) <
      0
    ) {
      const index = tr;
      tr = bl;
      bl = index;
      copyPattern(layer, tr, topRight);
      copyPattern(layer, bl, bottomLeft);
    }
    this.triple.tlIndex = tl;
    this.triple.trIndex = tr;
    this.triple.blIndex = bl;
    return this.triple;
  }

  private pickPolarity(layer: ScannerLayer, polarity: number): boolean {
    const pts = layer.patterns;
    const candidates = this.tmp32;
    let confirmed = 0;
    for (let i = 0; i < layer.patternCount; i++) {
      const state = layer.inverted[i] ?? 0;
      if ((state & 1) !== polarity || state & 2) continue;
      if ((pts[i * 4 + 3] ?? 0) >= 2) confirmed++;
    }
    const minimum = confirmed >= 3 ? 2 : 1;
    let count = 0;
    for (let i = 0; i < layer.patternCount; i++) {
      const state = layer.inverted[i] ?? 0;
      if ((state & 1) !== polarity || state & 2) continue;
      const confidence = pts[i * 4 + 3] ?? 0;
      if (confidence < minimum) continue;
      count = this.retain(i, -confidence, count, 16, 8);
    }
    if (count < 3) return false;
    const found = this.tmp32;
    found.fill(0, 16);
    const lowerIndex = this.scannerLayers.indexOf(layer);
    for (
      let upperIndex = lowerIndex + 1;
      upperIndex < this.scannerLayers.length;
      upperIndex++
    ) {
      const upper = this.scannerLayers[upperIndex];
      if (upper === undefined || !upper.used || !upper.found) continue;
      const scale = upper.context.scale / layer.context.scale;
      const offset = (scale - 1) / 2;
      for (let slot = 0; slot < count; slot++) {
        const at = 4 * (candidates[slot] ?? 0);
        const ms = pts[at + 2] ?? 0;
        let b0 = -1;
        let b1 = -1;
        let b2 = -1;
        let d0 = Number.POSITIVE_INFINITY;
        let d1 = Number.POSITIVE_INFINITY;
        let d2 = Number.POSITIVE_INFINITY;
        for (let i = 0; i < upper.patternCount; i++) {
          const upperState = upper.inverted[i] ?? 0;
          if ((upperState & 1) !== polarity || upperState & 2) continue;
          const pos = 4 * i;
          const mappedMs = scale * (upper.patterns[pos + 2] ?? 0);
          const smallest = Math.min(ms, mappedMs);
          const largest = Math.max(ms, mappedMs);
          if (largest > 2 * smallest) continue;
          const dx =
            scale * (upper.patterns[pos] ?? 0) + offset - (pts[at] ?? 0);
          const dy =
            scale * (upper.patterns[pos + 1] ?? 0) +
            offset -
            (pts[at + 1] ?? 0);
          const dist = dx * dx + dy * dy;
          if (dist >= 4 * largest ** 2 || dist >= d2) continue;
          if (dist < d0) {
            b2 = b1;
            d2 = d1;
            b1 = b0;
            d1 = d0;
            b0 = i;
            d0 = dist;
          } else if (dist < d1) {
            b2 = b1;
            d2 = d1;
            b1 = i;
            d1 = dist;
          } else {
            b2 = i;
            d2 = dist;
          }
        }
        const base = 16 + (upperIndex * 16 + slot) * 3;
        found[base] = b0 + 1;
        found[base + 1] = b1 + 1;
        found[base + 2] = b2 + 1;
      }
    }
    const moduleRatioMax = count === 3 ? 1.8 : 1.4;
    let best0 = -1;
    let best1 = -1;
    let best2 = -1;
    let bestScale = 0;
    let bestScore = Number.POSITIVE_INFINITY;
    let bestConfidence = 0;
    let rankedScore = Number.POSITIVE_INFINITY;
    let rankedConfidence = 0;
    let ranked0 = -1;
    let ranked1 = -1;
    let ranked2 = -1;
    let rankedRelative = Number.POSITIVE_INFINITY;
    for (let i = 0; i < count - 2; i++) {
      const i0 = candidates[i] ?? 0;
      const p0 = i0 * 4;
      for (let j = i + 1; j < count - 1; j++) {
        const i1 = candidates[j] ?? 0;
        const p1 = i1 * 4;
        const d01 = dist2(pts, p0, p1);
        for (let k = j + 1; k < count; k++) {
          const i2 = candidates[k] ?? 0;
          const p2 = i2 * 4;
          const ms0 = pts[p0 + 2] ?? 0;
          const ms1 = pts[p1 + 2] ?? 0;
          const ms2 = pts[p2 + 2] ?? 0;
          const minMs = Math.min(ms0, ms1, ms2);
          const maxMs = Math.max(ms0, ms1, ms2);
          const c0 = pts[p0 + 3] ?? 0;
          const c1 = pts[p1 + 3] ?? 0;
          const c2 = pts[p2 + 3] ?? 0;
          const nativeConfidence = Math.min(c0, c1, c2);
          if (
            maxMs > moduleRatioMax * minMs &&
            (count !== 8 || nativeConfidence < 4)
          ) {
            let matched = false;
            upper: for (
              let upperIndex = lowerIndex + 1;
              upperIndex < this.scannerLayers.length;
              upperIndex++
            ) {
              let first = 0;
              let second = 0;
              for (let role = 0; role < 3; role++) {
                const slot = role ? (role === 1 ? j : k) : i;
                const base = 16 + (upperIndex * 16 + slot) * 3;
                let selected = 0;
                for (let rank = 0; rank < 3; rank++) {
                  const candidate = found[base + rank] ?? 0;
                  if (
                    !candidate ||
                    candidate === first ||
                    candidate === second
                  ) {
                    continue;
                  }
                  selected = candidate;
                  break;
                }
                if (!selected) continue upper;
                if (!role) first = selected;
                else if (role === 1) second = selected;
              }
              matched = true;
              break;
            }
            if (!matched) continue;
          }
          const d12 = dist2(pts, p1, p2);
          const d02 = dist2(pts, p0, p2);
          const a = Math.min(d01, d12, d02);
          const c = Math.max(d01, d12, d02);
          const b = d01 + d12 + d02 - a - c;
          const geometry = Math.abs(c - 2 * b) + Math.abs(c - 2 * a);
          const confidence = c0 + c1 + c2;
          if (geometry < bestScore) {
            bestScore = geometry;
            bestScale = c;
            bestConfidence = confidence;
            best0 = i0;
            best1 = i1;
            best2 = i2;
          }
          if (count > 8) continue;
          const score = geometry / c - 0.01 * confidence;
          if (score >= rankedScore) continue;
          rankedScore = score;
          rankedConfidence = confidence;
          rankedRelative = geometry / c;
          ranked0 = i0;
          ranked1 = i1;
          ranked2 = i2;
        }
      }
    }
    if (best0 < 0) return false;
    let relative = bestScore / bestScale;
    if (
      (count <= 7 && relative >= 0.08 && relative <= 0.12) ||
      (count > 7 &&
        count <= 8 &&
        rankedConfidence >= 2 * bestConfidence &&
        rankedConfidence <= 4 * bestConfidence)
    ) {
      best0 = ranked0;
      best1 = ranked1;
      best2 = ranked2;
      relative = rankedRelative;
    }
    const base = polarity * 4;
    const state = this.tmp64;
    state[base] = best0;
    state[base + 1] = best1;
    state[base + 2] = best2;
    state[base + 3] = relative;
    return true;
  }

  private timing(s: Plane, map: Float64Array, size: number): boolean {
    let gh = 0;
    let gv = 0;
    let n = 0;
    const N = size - 2 * 8;
    const track = 6.5;
    for (let i = 8; i < size - 8; i++) {
      const c = i + 0.5;
      const e = 1 - (i & 1);
      if (this.read(s, map, c, track) === e) gh++;
      if (this.read(s, map, track, c) === e) gv++;
      n++;
      if (100 * (gh + gv + 2 * (N - n)) < 150 * N && gh !== n && gv !== n) {
        return false;
      }
    }
    return 100 * (gh + gv) >= 150 * N || gh === N || gv === N;
  }

  private findBasicAlign(
    layer: ScannerLayer,
    ex: number,
    ey: number,
    ms: number,
  ): boolean {
    const R = Math.max(Math.round(5 * ms), 8);
    let found = false;
    let bestD = Number.POSITIVE_INFINITY;
    const yLo = Math.max(1, Math.round(ey - R));
    const yHi = Math.min(layer.height - 2, Math.round(ey + R));
    const xLo = Math.max(1, Math.round(ex - R));
    const xHi = Math.min(layer.width - 2, Math.round(ex + R));
    const dark = +!this.invertedProjection;
    const capV = Math.ceil(3 * ms) - 1;
    for (let y = yLo; y <= yHi; y++) {
      let x = xLo;
      if (bit(layer, x - 1, y) === dark) {
        x += run(layer, x, y, 1, 0, dark, Number.POSITIVE_INFINITY);
      }
      while (x <= xHi) {
        x += run(layer, x, y, 1, 0, 1 - dark, Number.POSITIVE_INFINITY);
        if (x > xHi) break;
        const w = run(layer, x, y, 1, 0, dark, xHi + 1 - x);
        const cx = x + w / 2;
        const cxi = Math.round(cx);
        x += w + 1;
        if (w < 0.4 * ms || w > 2.5 * ms) continue;
        const up = run(layer, cxi, y - 1, 0, -1, dark, capV);
        const down = run(layer, cxi, y + 1, 0, 1, dark, capV);
        const h = up + down + 1;
        if (h < 0.4 * ms || h > 2.5 * ms) continue;
        const cy = y - up + h / 2;
        const dist = (cx - ex) * (cx - ex) + (cy - ey) * (cy - ey);
        if (dist < bestD) {
          bestD = dist;
          found = true;
          this.alignPoint.x = cx;
          this.alignPoint.y = cy;
        }
      }
    }
    return found;
  }

  private report(
    t: Triple,
    br: Point,
    aligners: LocatedAligner[],
    ms: number,
    size: number,
    ctx: Ctx,
  ): void {
    if (!ctx.opts.pointsOnDetect) return;
    const { tl, tr, bl } = t;
    const { scale, ox, oy } = ctx;
    const pt = (point: Point): Point => ({
      x: point.x * scale + ox,
      y: point.y * scale + oy,
    });
    const map = this.map;
    this.mapFinderQuad(map, size, t, br.x, br.y);
    const project = (x: number, y: number): Point => pt(mapPoint(map, x, y));
    const quad = (
      left: number,
      top: number,
      right: number,
      bottom: number,
    ): Quad => [
      project(left, top),
      project(right, top),
      project(right, bottom),
      project(left, bottom),
    ];
    const marker = (
      point: Point,
      moduleSize: number,
      x: number,
      y: number,
      radius: number,
    ): FinderPoint => {
      const center = pt(point);
      const expected = project(x, y);
      const corners = quad(x - radius, y - radius, x + radius, y + radius);
      const dx = center.x - expected.x;
      const dy = center.y - expected.y;
      if (dx || dy) {
        for (const corner of corners) {
          corner.x += dx;
          corner.y += dy;
        }
      }
      return {
        x: center.x,
        y: center.y,
        moduleSize: moduleSize * scale,
        corners,
      };
    };
    const c = 3.5;
    const pad = 1;
    const bounds = quad(0, 0, size, size);
    const xs = bounds.map((point) => point.x);
    const ys = bounds.map((point) => point.y);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    this.points = {
      tl: marker(tl, tl.ms, c, c, c),
      tr: marker(tr, tr.ms, size - c, c, c),
      br: project(size - c, size - c),
      bl: marker(bl, bl.ms, c, size - c, c),
      aligners: aligners.map(({ point, x, y }) => marker(point, ms, x, y, 2.5)),
      bounds,
      outline: quad(-pad, -pad, size + pad, size + pad),
      boundingBox: {
        x: minX,
        y: minY,
        width: Math.max(...xs) - minX,
        height: Math.max(...ys) - minY,
      },
    };
  }

  private upgrade(p: Plane, map: Float64Array, ctx: Ctx): number {
    const fine = ctx.fine;
    if (!fine) return 0;
    const sc = 1 << fine.r;
    const off = (sc - 1) / 2;
    const scaled = this.to;
    for (let i = 0; i < 6; i++) {
      scaled[i] = sc * (map[i] ?? 0) + off * (map[6 + (i % 3)] ?? 0);
    }
    scaled[6] = map[6] ?? 0;
    scaled[7] = map[7] ?? 0;
    scaled[8] = map[8] ?? 0;
    const plane = this.finePlane;
    const sh = p.sh + fine.r;
    plane.d = fine.luma.data;
    plane.cut = p.cut;
    plane.W = Math.min(fine.luma.width, p.bw << sh);
    plane.H = Math.min(fine.luma.height, ((p.cut.length / p.bw) | 0) << sh);
    plane.bw = p.bw;
    plane.sh = sh;
    return sc;
  }

  private decodeGrid(size: number): Attempt {
    const result = this.decodeOriented(size);
    if (!(result instanceof Error)) return result;
    const grid = this.grid;
    for (let y = 1; y < size; y++) {
      for (let x = 0; x < y; x++) {
        const a = y * size + x;
        const b = x * size + y;
        const tmp = grid[a] ?? 0;
        grid[a] = grid[b] ?? 0;
        grid[b] = tmp;
      }
    }
    const mirrored = this.decodeOriented(size);
    return mirrored instanceof Error ? result : mirrored;
  }

  private decodeOriented(size: number): Attempt {
    let decoded: Attempt = FAIL.format;
    if (!checkVersion(this.grid, size)) {
      decoded = FAIL.version;
    } else {
      const m = this.grid;
      let f1 = 0;
      let f2 = 0;
      for (let i = 0; i < 15; i++) {
        const b1 =
          i < 6
            ? (m[i * size + 8] ?? 0)
            : i < 8
              ? (m[(i + 1) * size + 8] ?? 0)
              : i === 8
                ? (m[8 * size + 7] ?? 0)
                : (m[8 * size + 14 - i] ?? 0);
        const b2 =
          i < 8
            ? (m[8 * size + size - 1 - i] ?? 0)
            : (m[(size - 15 + i) * size + 8] ?? 0);
        f1 |= b1 << i;
        f2 |= b2 << i;
      }
      let aEcc = -1;
      let bEcc = -1;
      let aMask = 0;
      let bMask = 0;
      let aDistance = 0;
      let bDistance = 0;
      for (let eccIdx = 0; eccIdx < ECC_LEVELS.length; eccIdx++) {
        const level = ECC_LEVELS[eccIdx];
        if (level === undefined) continue;
        for (let mask = 0; mask < 8; mask++) {
          const bits = formatBits(level, mask);
          const d1 = popcnt(bits ^ f1);
          const d2 = popcnt(bits ^ f2);
          if (d1 <= 3) {
            aEcc = eccIdx;
            aMask = mask;
            aDistance = d1;
          }
          if (d2 <= 3) {
            bEcc = eccIdx;
            bMask = mask;
            bDistance = d2;
          }
        }
      }
      const same = aEcc === bEcc && aMask === bMask;
      const firstB =
        bEcc >= 0 && (aEcc < 0 || (!same && bDistance < aDistance));
      const aFormat = aEcc < 0 ? -1 : (aEcc << 3) | aMask;
      const bFormat = bEcc < 0 ? -1 : (bEcc << 3) | bMask;
      const first = firstB ? bFormat : aFormat;
      const second = firstB ? aFormat : bEcc >= 0 && !same ? bFormat : -1;
      for (let formatValue = first; formatValue >= 0; ) {
        decoded = this.decodeWithFormat(size, formatValue);
        if (!(decoded instanceof Error)) break;
        formatValue = formatValue === first ? second : -1;
      }
    }
    return decoded;
  }

  private correctBlock(
    fun: Uint8Array,
    offset: number,
    length: number,
    words: number,
  ): boolean {
    const syndromes = 0;
    const sigma = words;
    const previous = 2 * words + 1;
    const next = 3 * words + 2;
    const products = rsCached(words).mul32;
    const rem = this.remainder;
    const stride = (words + 3) >> 2;
    const last = stride - 1;
    rem.fill(0, 0, stride);
    for (let i = 0; i < length; i++) {
      const base = ((fun[offset + i] ?? 0) ^ ((rem[0] ?? 0) & 0xff)) * stride;
      for (let j = 0; j < last; j++) {
        rem[j] =
          (((rem[j] ?? 0) >>> 8) | ((rem[j + 1] ?? 0) << 24)) ^
          (products[base + j] ?? 0);
      }
      rem[last] = ((rem[last] ?? 0) >>> 8) ^ (products[base + last] ?? 0);
    }
    let dirty = 0;
    for (let j = 0; j < stride; j++) dirty |= rem[j] ?? 0;
    if (!dirty) return true;
    for (let k = 0; k < words; k++) {
      fun[next + k] = ((rem[k >> 2] ?? 0) >> ((k & 3) * 8)) & 0xff;
    }
    for (let i = 0; i < words; i++) {
      let value = 0;
      const expI = EXP[i] ?? 0;
      for (let k = 0; k < words; k++) {
        value = mul(value, expI) ^ (fun[next + k] ?? 0);
      }
      fun[syndromes + i] = mul(value, EXP[255 - ((i * words) % 255)] ?? 0);
    }
    fun.fill(0, sigma, sigma + words + 1);
    fun.fill(0, previous, previous + words + 1);
    fun[sigma] = 1;
    fun[previous] = 1;
    let sigmaLength = 1;
    let previousLength = 1;
    let degree = 0;
    let shift = 1;
    let discrepancy = 1;
    for (let n = 0; n < words; n++) {
      let delta = fun[syndromes + n] ?? 0;
      for (let i = 1; i <= degree; i++) {
        delta ^= mul(fun[sigma + i] ?? 0, fun[syndromes + n - i] ?? 0);
      }
      if (!delta) {
        shift++;
        continue;
      }
      const coefficient = mul(delta, inv(discrepancy));
      const nextLength = Math.max(sigmaLength, previousLength + shift);
      for (let i = 0; i < nextLength; i++) {
        fun[next + i] =
          (i < sigmaLength ? (fun[sigma + i] ?? 0) : 0) ^
          (i >= shift && i - shift < previousLength
            ? mul(coefficient, fun[previous + i - shift] ?? 0)
            : 0);
      }
      if (2 * degree <= n) {
        fun.copyWithin(previous, sigma, sigma + sigmaLength);
        previousLength = sigmaLength;
        degree = n + 1 - degree;
        discrepancy = delta;
        shift = 1;
      } else {
        shift++;
      }
      fun.copyWithin(sigma, next, next + nextLength);
      sigmaLength = nextLength;
    }
    while (sigmaLength > 1 && !(fun[sigma + sigmaLength - 1] ?? 0)) {
      sigmaLength--;
    }
    const errors = sigmaLength - 1;
    if (!errors || 2 * errors > words) return false;
    const omega = previous;
    fun.fill(0, omega, omega + words);
    for (let i = 0; i < sigmaLength; i++) {
      for (let j = 0; i + j < words; j++) {
        fun[omega + i + j] =
          (fun[omega + i + j] ?? 0) ^
          mul(fun[sigma + i] ?? 0, fun[syndromes + j] ?? 0);
      }
    }
    const locations = next;
    let locationCount = 0;
    for (let i = 1; i < 256 && locationCount < errors; i++) {
      if (!evalLow(fun, sigma, sigmaLength, i)) {
        fun[locations + locationCount++] = inv(i);
      }
    }
    if (locationCount !== errors) return false;
    for (let i = 0; i < locationCount; i++) {
      const location = fun[locations + i] ?? 0;
      const blockPos = length - 1 - (LOG[location] ?? 0);
      if (blockPos < 0) return false;
      const inverse = inv(location);
      let denominator = 1;
      for (let j = 0; j < locationCount; j++) {
        if (i !== j) {
          denominator = mul(
            denominator,
            1 ^ mul(fun[locations + j] ?? 0, inverse),
          );
        }
      }
      fun[offset + blockPos] =
        (fun[offset + blockPos] ?? 0) ^
        mul(evalLow(fun, omega, words, inverse), inv(denominator));
    }
    return true;
  }

  private decodeWithFormat(size: number, formatValue: number): Attempt {
    const eccIndex = formatValue >> 3;
    const eccLevel = ECC_LEVELS[eccIndex];
    if (eccLevel === undefined) return FAIL.format;
    const mask = formatValue & 7;
    const ver = (size - 17) / 4;
    const fun = this.tmp8;
    fun.fill(0, 0, size * size);
    for (let finder = 0; finder < 3; finder++) {
      const fx = finder === 1 ? size - 7 : 0;
      const fy = finder === 2 ? size - 7 : 0;
      for (let dy = -1; dy < 8; dy++) {
        for (let dx = -1; dx < 8; dx++) {
          const x = fx + dx;
          const y = fy + dy;
          if (x >= 0 && y >= 0 && x < size && y < size) {
            fun[y * size + x] = 1;
          }
        }
      }
    }
    const count = this.setAlignments(ver);
    const align = this.tmp8;
    for (let yi = 0; yi < count; yi++) {
      for (let xi = 0; xi < count; xi++) {
        const ax = align[xi] ?? 0;
        const ay = align[yi] ?? 0;
        if (fun[ay * size + ax]) continue;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            fun[(ay + dy) * size + ax + dx] = 1;
          }
        }
      }
    }
    for (let i = 0; i < size; i++) {
      fun[6 * size + i] = 1;
      fun[i * size + 6] = 1;
    }
    for (let i = 0; i <= 8; i++) {
      fun[i * size + 8] = 1;
      fun[8 * size + i] = 1;
      if (i < 8) {
        fun[8 * size + size - 1 - i] = 1;
        fun[(size - 1 - i) * size + 8] = 1;
      }
    }
    if (ver >= 7) {
      for (let i = 0; i < 18; i++) {
        const x = size - 11 + (i % 3);
        const y = (i / 3) | 0;
        fun[y * size + x] = 1;
        fun[x * size + y] = 1;
      }
    }
    const bytes = this.codewords;
    const total = BYTES[ver - 1] ?? 0;
    const limit = 8 * total;
    const grid = this.grid;
    let bitPos = 0;
    let acc = 0;
    let dir = -1;
    let y = size - 1;
    for (let xOffset = size - 1; xOffset > 0; xOffset -= 2) {
      if (xOffset === 6) xOffset = 5;
      let mask0 = 0;
      let mask1 = 0;
      for (let i = 0; i < 12; i++) {
        mask0 |= ((maskBits(xOffset, i) >> mask) & 1) << i;
        mask1 |= ((maskBits(xOffset - 1, i) >> mask) & 1) << i;
      }
      let ym = y % 12;
      for (;;) {
        const row = y * size;
        for (let j = 0; j < 2; j++) {
          const x = xOffset - j;
          if (fun[row + x]) continue;
          if (bitPos < limit) {
            acc =
              (acc << 1) |
              ((grid[row + x] ?? 0) ^ (((j ? mask1 : mask0) >> ym) & 1));
            if ((bitPos & 7) === 7) {
              bytes[bitPos >> 3] = acc;
              acc = 0;
            }
          }
          bitPos++;
        }
        if (y + dir < 0 || y + dir >= size) break;
        y += dir;
        ym += dir;
        if (ym < 0) ym = 11;
        else if (ym === 12) ym = 0;
      }
      dir = -dir;
    }
    const words = WORDS_PER_BLOCK[eccLevel][ver - 1] ?? 0;
    const blocks = ECC_BLOCKS[eccLevel][ver - 1] ?? 1;
    const shortLen = Math.floor(total / blocks) - words;
    const shortBlocks = blocks - (total % blocks);
    const blockBase = 4 * words + 3;
    const blockLen = shortLen + words;
    let pos = 0;
    for (let phase = 0; phase < 2; phase++) {
      for (let i = 0; i < (phase ? words : shortLen + 1); i++) {
        for (let block = 0; block < blocks; block++) {
          const length = blockLen + +(block >= shortBlocks);
          if (!phase && i >= length - words) continue;
          const offset =
            blockBase + block * blockLen + Math.max(0, block - shortBlocks);
          fun[offset + (phase ? length - words : 0) + i] = bytes[pos++] ?? 0;
        }
      }
    }
    const dataLen = total - words * blocks;
    pos = 0;
    for (let block = 0; block < blocks; block++) {
      const offset =
        blockBase + block * blockLen + Math.max(0, block - shortBlocks);
      const length = blockLen + +(block >= shortBlocks);
      if (!this.correctBlock(fun, offset, length, words)) return FAIL.rs;
      const end = offset + length - words;
      for (let i = offset; i < end; i++) {
        bytes[pos++] = fun[i] ?? 0;
      }
    }
    return this.decodePayload(bytes, dataLen, ver);
  }

  private projectQuad(
    s: Plane,
    map: Float64Array,
    size: number,
    left: number,
    right: number,
    top: number,
    bottom: number,
  ): void {
    const { W, H, d, cut, sh, bw } = s;
    const grid = this.grid;
    const inverted = this.invertedProjection;
    const m0 = map[0] ?? 0;
    const m1 = map[1] ?? 0;
    const m2 = map[2] ?? 0;
    const m3 = map[3] ?? 0;
    const m4 = map[4] ?? 0;
    const m5 = map[5] ?? 0;
    const m6 = map[6] ?? 0;
    const m7 = map[7] ?? 0;
    const m8 = map[8] ?? 0;
    for (let y = top; y < bottom; y++) {
      const my = y + 0.5;
      const rx = m1 * my;
      const ry = m4 * my;
      const rd = m7 * my;
      for (let x = left; x < right; x++) {
        const mx = x + 0.5;
        const den = m6 * mx + rd + m8;
        const px = Math.floor((m0 * mx + rx + m2) / den);
        const py = Math.floor((m3 * mx + ry + m5) / den);
        let value = 0;
        if (px >= 0 && py >= 0 && px < W && py < H) {
          const dark =
            (d[py * W + px] ?? 0) <= (cut[(py >> sh) * bw + (px >> sh)] ?? 0);
          value = dark !== inverted ? 1 : 0;
        }
        grid[y * size + x] = value;
      }
    }
  }

  private projectMap(s: Plane, map: Float64Array, size: number): Attempt {
    const ok = this.timing(s, map, size);
    if (ok) this.projectQuad(s, map, size, 0, size, 0, size);
    return ok ? this.decodeGrid(size) : FAIL.timing;
  }

  private confirm(s: Plane, map: Float64Array, size: number): boolean {
    let ok = this.timing(s, map, size);
    if (ok) {
      for (let i = 0; i < 18; i++) {
        const x = size - 11 + (i % 3);
        const y = (i / 3) | 0;
        this.grid[y * size + x] = this.read(s, map, x + 0.5, y + 0.5);
        this.grid[x * size + y] = this.read(s, map, y + 0.5, x + 0.5);
      }
      ok = checkVersion(this.grid, size);
    }
    return ok;
  }

  private projectWith(
    layer: ScannerLayer,
    triple: ScannerTriple,
    pitch: number,
  ): Attempt {
    this.invertedProjection = triple.inverted;
    const result = this.projectWithInternal(layer, triple, pitch);
    this.invertedProjection = false;
    return result;
  }

  private projectWithInternal(
    layer: ScannerLayer,
    triple: ScannerTriple,
    pitch: number,
  ): Attempt {
    const inverted = triple.inverted;
    const p = layer.plane;
    const t = triple;
    const ctx = layer.context;
    let failed: Attempt = FAIL.dimension;
    const { tl, tr, bl } = t;
    const ms = (tl.ms + tr.ms + bl.ms) / 3;
    const minMs = Math.min(tl.ms, tr.ms, bl.ms);
    const maxMs = Math.max(tl.ms, tr.ms, bl.ms);
    const ax = tr.x - tl.x;
    const ay = tr.y - tl.y;
    const bx = bl.x - tl.x;
    const by = bl.y - tl.y;
    const area = Math.abs(ax * by - ay * bx);
    const span = Math.max(Math.abs(ay), Math.abs(by));
    const medianMs = tl.ms + tr.ms + bl.ms - minMs - maxMs;
    const medianEst =
      span > 0 && medianMs > 0
        ? area / (span * medianMs) + 7
        : Number.POSITIVE_INFINITY;
    const length = distance(tl, tr);
    const est = pitch
      ? length / pitch + 7
      : maxMs > (10 / 9) * minMs
        ? (length * 2) / (tl.ms + tr.ms) + 7
        : medianEst;
    const snapped = snapSize(est);
    const meanEst =
      span > 0 && ms > 0 ? area / (span * ms) + 7 : Number.POSITIVE_INFINITY;
    const mean = snapSize(meanEst);
    for (let i = 0; i < 4; i++) {
      const size =
        i === 0
          ? snapped
          : i === 1
            ? mean
            : i === 2
              ? snapped - 4
              : snapped + 4;
      const estimate = i === 1 ? meanEst : est;
      if ((i > 0 && size === snapped) || (i > 1 && size === mean)) continue;
      if (size < 21 || size > 177 || Math.abs(size - estimate) > 6) continue;
      this.decodedSize = size;
      this.reserve(size);
      const f = 1 - 3 / (size - 7);
      const brEstX = tl.x + (tr.x - tl.x + bl.x - tl.x) * f;
      const brEstY = tl.y + (tr.y - tl.y + bl.y - tl.y) * f;
      let found = false;
      if (size >= 25) {
        if (inverted || !this.perspective(t, t.tl.ms, t.tr.ms, t.bl.ms)) {
          found = this.findBasicAlign(layer, brEstX, brEstY, ms);
        } else {
          const sumAx = tr.x + bl.x - 2 * tl.x;
          const sumAy = tr.y + bl.y - 2 * tl.y;
          const scale =
            (sumAx * (brEstX - tl.x) + sumAy * (brEstY - tl.y)) /
            (sumAx * sumAx + sumAy * sumAy);
          const map = this.map;
          const predictedDen =
            ((map[6] ?? 0) + (map[7] ?? 0)) * scale + (map[8] ?? 0);
          const dx =
            (((map[0] ?? 0) + (map[1] ?? 0)) * scale + (map[2] ?? 0)) /
              predictedDen -
            brEstX;
          const dy =
            (((map[3] ?? 0) + (map[4] ?? 0)) * scale + (map[5] ?? 0)) /
              predictedDen -
            brEstY;
          if (dx * dx + dy * dy <= 9 * ms * ms) {
            found = this.findBasicAlign(layer, brEstX, brEstY, ms);
          } else {
            const tlMs = finderPitch(layer, tl);
            const trMs = finderPitch(layer, tr);
            const blMs = finderPitch(layer, bl);
            if (tlMs && trMs && blMs && this.perspective(t, tlMs, trMs, blMs)) {
              const side = 3 / (1 - scale);
              found = this.searchAlign(p, map, scale, side, 0, 0, 1, false);
            }
          }
        }
      }
      failed = FAIL.alignment;
      const attempts = found ? 2 : 1;
      for (let attempt = 0; attempt < attempts; attempt++) {
        const align = !attempt && found;
        const brX = align ? this.alignPoint.x : brEstX;
        const brY = align ? this.alignPoint.y : brEstY;
        const brPoint: Point | undefined = ctx.opts.pointsOnDetect
          ? { x: brX, y: brY }
          : undefined;
        if (brPoint !== undefined) {
          const inset = size - 6.5;
          const aligners = align
            ? [{ point: this.alignPoint, x: inset, y: inset }]
            : [];
          this.report(t, brPoint, aligners, ms, size, ctx);
        }
        const map = this.map;
        this.mapFinderQuad(map, size, t, brX, brY);
        const version = (size - 17) / 4;
        if (version < 7) {
          failed = this.projectMap(p, map, size);
          if (!(failed instanceof Error)) return failed;
          if (this.upgrade(p, map, ctx)) {
            failed = this.projectMap(this.finePlane, this.to, size);
            if (!(failed instanceof Error)) return failed;
          }
        } else {
          const fine = this.upgrade(p, map, ctx);
          const sp = fine ? this.finePlane : p;
          const sm = fine ? this.to : map;
          let confirmed = this.confirm(sp, sm, size);
          if (!confirmed && fine) confirmed = this.confirm(p, map, size);
          if (confirmed) {
            const tileFine = sp === this.finePlane;
            const sc = tileFine ? fine : 1;
            const off = (sc - 1) / 2;
            const count = this.setAlignments(version);
            const positions = this.tmp8;
            const nodes = this.tmp64;
            const located = this.tmp64;
            const last = positions[count - 1] ?? 0;
            const c = 0.5;
            let locatedCount = 0;
            let tileBrX = 0;
            let tileBrY = 0;
            let hasTileBr = false;
            for (let yi = 0; yi < count; yi++) {
              for (let xi = 0; xi < count; xi++) {
                const x = positions[xi] ?? 0;
                const y = positions[yi] ?? 0;
                const overlapsFinder =
                  (x === 6 && (y === 6 || y === last)) ||
                  (x === last && y === 6);
                const node = (yi * count + xi) * 2;
                if (
                  !overlapsFinder &&
                  this.searchAlign(sp, sm, c, 1, x, y, c, true)
                ) {
                  const pos = 7 * 7 * 2 + locatedCount * 4;
                  located[pos] = this.alignPoint.x;
                  located[pos + 1] = this.alignPoint.y;
                  located[pos + 2] = x + c;
                  located[pos + 3] = y + c;
                  locatedCount++;
                  if (x === last && y === last) {
                    hasTileBr = true;
                    tileBrX = this.alignPoint.x;
                    tileBrY = this.alignPoint.y;
                  }
                  nodes[node] = this.alignPoint.x;
                  nodes[node + 1] = this.alignPoint.y;
                } else {
                  const q = mapPoint(sm, x + c, y + c);
                  nodes[node] = q.x;
                  nodes[node + 1] = q.y;
                }
              }
            }
            if (!locatedCount) {
              failed = FAIL.alignment;
            } else {
              for (let yi = 0; yi < count - 1; yi++) {
                for (let xi = 0; xi < count - 1; xi++) {
                  const left = positions[xi] ?? 0;
                  const right = positions[xi + 1] ?? 0;
                  const top = positions[yi] ?? 0;
                  const bottom = positions[yi + 1] ?? 0;
                  const tlNode = (yi * count + xi) * 2;
                  const trNode = tlNode + 2;
                  const blNode = ((yi + 1) * count + xi) * 2;
                  const brNode = blNode + 2;
                  const tile = this.map;
                  packQuad(
                    this.from,
                    left + c,
                    top + c,
                    right + c,
                    top + c,
                    right + c,
                    bottom + c,
                    left + c,
                    bottom + c,
                  );
                  packQuad(
                    this.to,
                    nodes[tlNode] ?? 0,
                    nodes[tlNode + 1] ?? 0,
                    nodes[trNode] ?? 0,
                    nodes[trNode + 1] ?? 0,
                    nodes[brNode] ?? 0,
                    nodes[brNode + 1] ?? 0,
                    nodes[blNode] ?? 0,
                    nodes[blNode + 1] ?? 0,
                  );
                  this.mapQuad(tile);
                  this.projectQuad(
                    sp,
                    tile,
                    size,
                    xi ? left : 0,
                    xi === count - 2 ? size : right,
                    yi ? top : 0,
                    yi === count - 2 ? size : bottom,
                  );
                }
              }
              if (brPoint !== undefined) {
                const reportAligners: LocatedAligner[] = [];
                for (let i = 0; i < locatedCount; i++) {
                  const pos = 7 * 7 * 2 + i * 4;
                  reportAligners.push({
                    point: {
                      x: ((located[pos] ?? 0) - off) / sc,
                      y: ((located[pos + 1] ?? 0) - off) / sc,
                    },
                    x: located[pos + 2] ?? 0,
                    y: located[pos + 3] ?? 0,
                  });
                }
                this.report(
                  t,
                  hasTileBr
                    ? { x: (tileBrX - off) / sc, y: (tileBrY - off) / sc }
                    : brPoint,
                  reportAligners,
                  ms,
                  size,
                  ctx,
                );
              }
              failed = this.decodeGrid(size);
            }
            if (!(failed instanceof Error)) return failed;
            failed = this.projectMap(sp, sm, size);
            if (!(failed instanceof Error)) return failed;
            if (fine) {
              failed = this.projectMap(p, map, size);
              if (!(failed instanceof Error)) return failed;
            }
          } else {
            failed = FAIL.version;
          }
        }
      }
    }
    return failed;
  }

  private *scan(cooperative: boolean): DecodeWalk<DecodeResult> {
    if (!this.staged) throw new Error("expected addImage before decode");
    const layers = this.scannerLayers;
    this.points = undefined;
    let failed: Error = FAIL.finder;
    if (!this.resized) {
      for (let i = 1; i < layers.length; i++) {
        const layer = layers[i];
        const prev = layers[i - 1];
        if (layer === undefined || prev === undefined || !layer.used) break;
        const src = prev.luma;
        const dst = layer.luma;
        const width = prev.width;
        const rows = cooperative ? 64 : layer.height;
        for (let y = 0; y < layer.height; y += rows) {
          scanRows.resize(
            src,
            dst,
            width,
            layer.width,
            y,
            Math.min(layer.height, y + rows),
          );
          if (cooperative && y + rows < layer.height) this.retryStart += yield;
        }
      }
      this.resized = true;
    }
    walk: for (let mandatory = true; ; mandatory = false) {
      let attempted = false;
      for (let i = layers.length - 1; i >= 0; i--) {
        if (
          !mandatory &&
          (!this.retries ||
            (this.timeLimit !== Number.POSITIVE_INFINITY &&
              Date.now() - this.retryStart >= this.timeLimit))
        ) {
          break walk;
        }
        const layer = layers[i];
        if (layer === undefined || !layer.used || !layer.search) continue;
        if (!layer.found) {
          const bHeight = layer.blockHeight;
          const blockRows = cooperative ? 16 : bHeight;
          for (let y = 0; y < bHeight; y += blockRows) {
            scanRows.blocks(layer, y, Math.min(bHeight, y + blockRows));
            if (cooperative && y + blockRows < bHeight) {
              this.retryStart += yield;
            }
          }
          const matrix = layer.bitmap;
          matrix.fill(0, 0, layer.words * layer.height);
          for (let y = 0; y < bHeight; y += blockRows) {
            scanRows.bitmap(layer, y, Math.min(bHeight, y + blockRows));
            if (cooperative && y + blockRows < bHeight) {
              this.retryStart += yield;
            }
          }
          if (this.opts.imageOnBitmap) {
            this.opts.imageOnBitmap(
              darkToImage(layer.width, layer.height, (x, y) =>
                bit(layer, x, y),
              ),
            );
          }
          layer.patternCount = 0;
          const finderRows = cooperative ? 32 : layer.height;
          for (let y = 0; y < layer.height; y += finderRows) {
            scanRows.find(layer, y, Math.min(layer.height, y + finderRows));
            if (cooperative && y + finderRows < layer.height) {
              this.retryStart += yield;
            }
          }
          layer.found = true;
        }
        let triple: ScannerTriple | undefined;
        if (mandatory) {
          this.exclude(layer);
          const ordinary = this.pickPolarity(layer, 0);
          const inverted = this.pickPolarity(layer, 1);
          if (ordinary || inverted) {
            const state = this.tmp64;
            const pts = layer.patterns;
            let polarity = 0;
            if (inverted) {
              const ordConfidence = ordinary
                ? (pts[(state[0] ?? 0) * 4 + 3] ?? 0) +
                  (pts[(state[1] ?? 0) * 4 + 3] ?? 0) +
                  (pts[(state[2] ?? 0) * 4 + 3] ?? 0)
                : 0;
              const invConfidence =
                (pts[(state[4] ?? 0) * 4 + 3] ?? 0) +
                (pts[(state[5] ?? 0) * 4 + 3] ?? 0) +
                (pts[(state[6] ?? 0) * 4 + 3] ?? 0);
              if (
                !ordinary ||
                ((state[7] ?? 0) + 0.1) * ordConfidence <
                  ((state[3] ?? 0) + 0.1) * invConfidence
              ) {
                polarity = 1;
              }
            }
            const base = polarity * 4;
            const w0 = (state[base] ?? 0) | 0;
            const w1 = (state[base + 1] ?? 0) | 0;
            const w2 = (state[base + 2] ?? 0) | 0;
            layer.pickSum = w0 + w1 + w2;
            layer.pickLo = Math.min(w0, w1, w2);
            layer.pickHi = Math.max(w0, w1, w2);
            triple = this.makeTriple(layer, w0, w1, w2);
            triple.inverted = polarity === 1;
          }
        } else {
          if (!layer.setsReady) {
            layer.setsReady = true;
            layer.setCount = 0;
            layer.setCursor = 0;
            let eligible = 0;
            for (let idx = 0; idx < layer.patternCount; idx++) {
              if ((layer.inverted[idx] ?? 0) & 2) continue;
              eligible++;
            }
            if (eligible >= 3) {
              const pts = layer.patterns;
              const neighbors = this.tmp32;
              const useFilters = eligible > 5;
              for (let idx = 0; idx < layer.patternCount - 2; idx++) {
                if (cooperative && idx && !(idx & 7)) this.retryStart += yield;
                const state = layer.inverted[idx] ?? 0;
                if (state & 2) continue;
                const inverted = Boolean(state & 1);
                const p0 = idx * 4;
                const ms0 = pts[p0 + 2] ?? 0;
                const maxDistance = ms0 * 177 * 1.5;
                const maxDistance2 = maxDistance * maxDistance;
                let count = 0;
                for (let other = idx + 1; other < layer.patternCount; other++) {
                  const otherState = layer.inverted[other] ?? 0;
                  if (otherState & 2 || Boolean(otherState & 1) !== inverted) {
                    continue;
                  }
                  const pos = other * 4;
                  const msOther = pts[pos + 2] ?? 0;
                  const smallest = Math.min(ms0, msOther);
                  const largest = Math.max(ms0, msOther);
                  if (useFilters && largest > 2.4 * smallest + 2 / 7) continue;
                  const dx = (pts[p0] ?? 0) - (pts[pos] ?? 0);
                  const dy = (pts[p0 + 1] ?? 0) - (pts[pos + 1] ?? 0);
                  const dist = dx * dx + dy * dy;
                  if (dist > maxDistance2) continue;
                  const rank = dist / (pts[pos + 3] ?? 1);
                  count = this.retain(other, rank, count, 15);
                }
                for (let u = 0; u < count - 1; u++) {
                  const i1 = neighbors[u] ?? 0;
                  const p1 = i1 * 4;
                  const d01 = dist2(pts, p0, p1);
                  for (let v = u + 1; v < count; v++) {
                    const i2 = neighbors[v] ?? 0;
                    const p2 = i2 * 4;
                    const d12 = dist2(pts, p1, p2);
                    const d02 = dist2(pts, p0, p2);
                    const a = Math.min(d01, d12, d02);
                    const c = Math.max(d01, d12, d02);
                    const b = d01 + d12 + d02 - a - c;
                    if (!a || !b || (useFilters && (a > 4 * b || b > 4 * a))) {
                      continue;
                    }
                    const da = Math.sqrt(a);
                    const db = Math.sqrt(b);
                    const moduleCount =
                      (da + db) /
                        (2 *
                          ((ms0 + (pts[p1 + 2] ?? 0) + (pts[p2 + 2] ?? 0)) /
                            3)) +
                      7;
                    if (moduleCount < 21 * 0.8 || moduleCount > 177 * 1.5) {
                      continue;
                    }
                    const cosine = (a + b - c) / (2 * Math.sqrt(a * b));
                    if (useFilters && Math.abs(cosine) > 0.5) continue;
                    const confidence =
                      (pts[p0 + 3] ?? 0) +
                      (pts[p1 + 3] ?? 0) +
                      (pts[p2 + 3] ?? 0);
                    const score = (da + db + Math.abs(da - db)) / confidence;
                    retainRetrySet(layer, score, inverted, idx, i1, i2);
                  }
                }
              }
              for (let end = layer.setCount - 1; end > 0; end--) {
                swapSet(layer, 0, end);
                siftDown(layer, end);
              }
            }
          }
          const sets = layer.sets;
          while (layer.setCursor < layer.setCount) {
            const pos = layer.setCursor++ * 5;
            const i0 = (sets[pos + 2] ?? 0) | 0;
            const i1 = (sets[pos + 3] ?? 0) | 0;
            const i2 = (sets[pos + 4] ?? 0) | 0;
            if (
              (layer.inverted[i0] ?? 0) & 2 ||
              (layer.inverted[i1] ?? 0) & 2 ||
              (layer.inverted[i2] ?? 0) & 2
            ) {
              continue;
            }
            if (
              i0 + i1 + i2 === layer.pickSum &&
              Math.min(i0, i1, i2) === layer.pickLo &&
              Math.max(i0, i1, i2) === layer.pickHi
            ) {
              continue;
            }
            triple = this.makeTriple(layer, i0, i1, i2);
            triple.inverted = Boolean(sets[pos + 1]);
            break;
          }
        }
        if (!triple) {
          if (cooperative) this.retryStart += yield;
          continue;
        }
        if (!mandatory && this.retries !== Number.POSITIVE_INFINITY) {
          this.retries--;
        }
        attempted = true;
        let pitch =
          !this.blocked &&
          Math.abs(triple.tr.y - triple.tl.y) >
            Math.abs(triple.tr.x - triple.tl.x)
            ? edgePitch(layer, triple.tl, triple.tr, triple.inverted)
            : 0;
        const fit = Boolean(
          pitch && distance(triple.tl, triple.tr) / pitch + 7 >= 45,
        );
        if (fit) {
          fitPattern(layer, triple.tl, triple.inverted);
          fitPattern(layer, triple.tr, triple.inverted);
          fitPattern(layer, triple.bl, triple.inverted);
          refineTriple(layer, triple);
          pitch = edgePitch(layer, triple.tl, triple.tr, triple.inverted);
        }
        let done = this.projectWith(layer, triple, pitch);
        if (done instanceof Error && !fit && refineTriple(layer, triple)) {
          done = this.projectWith(layer, triple, pitch);
        }
        const opts = layer.context.opts;
        if (!(done instanceof Error)) {
          if (opts.imageOnResult) {
            opts.imageOnResult(
              darkToImage(
                this.decodedSize,
                this.decodedSize,
                (x, y) => this.grid[y * this.decodedSize + x] ?? 0,
              ),
            );
          }
          const padding = 3.5 / (this.decodedSize - 7);
          const p = layer.patterns;
          const tl = 4 * triple.tlIndex;
          const tr = 4 * triple.trIndex;
          const bl = 4 * triple.blIndex;
          p[tl] = triple.tl.x;
          p[tl + 1] = triple.tl.y;
          p[tl + 2] = triple.trIndex;
          p[tl + 3] = triple.blIndex;
          p[tr] = triple.tr.x;
          p[tr + 1] = triple.tr.y;
          p[tr + 2] = padding;
          p[bl] = triple.bl.x;
          p[bl + 1] = triple.bl.y;
          if (!((layer.inverted[triple.tlIndex] ?? 0) & 2)) this.blocked++;
          if (!((layer.inverted[triple.trIndex] ?? 0) & 2)) this.blocked++;
          if (!((layer.inverted[triple.blIndex] ?? 0) & 2)) this.blocked++;
          layer.inverted[triple.tlIndex] =
            (layer.inverted[triple.tlIndex] ?? 0) | 2 | 4;
          layer.inverted[triple.trIndex] =
            (layer.inverted[triple.trIndex] ?? 0) | 2 | 8;
          layer.inverted[triple.blIndex] =
            (layer.inverted[triple.blIndex] ?? 0) | 2 | 8;
          for (const source of layers) {
            if (!source.found) continue;
            this.exclude(source);
          }
          if (this.points) this.opts.pointsOnDetect?.(this.points, done);
          return done;
        }
        failed = done;
        if (cooperative) this.retryStart += yield;
      }
      if (!mandatory && !attempted) break;
    }
    if (this.points) this.opts.pointsOnDetect?.(this.points, failed);
    return failed;
  }

  private *walk(
    cooperative: boolean,
    all: boolean,
  ): DecodeWalk<DecodeResult[]> {
    this.retryStart = Date.now();
    this.retries =
      this.effort === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : this.effort - 1;
    const results: DecodeResult[] = [];
    for (;;) {
      const result = yield* this.scan(cooperative);
      results.push(result);
      if (!all || result instanceof Error) return results;
      if (cooperative) this.retryStart += yield;
    }
  }

  decode(all = false): DecodeResult[] {
    this.beginOperation();
    try {
      return runDecode(this.walk(false, all));
    } finally {
      this.endOperation();
    }
  }

  async decodeAsync(all = false): Promise<DecodeResult[]> {
    this.beginOperation();
    try {
      return await runDecodeAsync(this.walk(true, all), this.timeLimit);
    } finally {
      this.endOperation();
    }
  }
}

/**
 * Decodes the first QR code found in an image frame.
 * Drop-in compatible with `qr/decode.js`.
 */
export const decodeQR: DecodeQR = (image, opts = {}) => {
  validateOpts(opts);
  validateAndNormalizeImage(image, opts.format);
  const scanner = new QRScanner({
    ...opts,
    maxSize: { height: image.height, width: image.width },
  });
  try {
    scanner.addImage(image, opts.format);
    const result = scanner.decode()[0];
    if (result === undefined) throw new Error("Unable to decode QR code");
    if (result instanceof Error) throw new Error(result.message);
    return result;
  } finally {
    scanner.clean();
  }
};

/**
 * Decodes every QR code in each image through one cooperatively scheduled scanner.
 */
export async function decodeQRBatch(
  images: readonly ImageInput[],
  opts: DecodeOpts & { maxSize?: Size } = {},
): Promise<DecodeResult[][]> {
  const maxSize = opts.maxSize ?? { width: 3840, height: 3840 };
  const scanner = new QRScanner({ ...opts, maxSize });
  const results: DecodeResult[][] = [];
  try {
    for (const image of images) {
      try {
        scanner.addImage(image, opts.format);
        results.push(await scanner.decodeAsync(true));
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        results.push([error]);
      }
    }
  } finally {
    scanner.clean();
  }
  return results;
}

export default decodeQR;
