import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type DecodeOpts, decodeQR, decodeQRBatch } from "../src/decode.js";
import { type EccLevel, encode, encodeQR } from "../src/index.js";

const ETH_ADDRESS = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const EIP681_URI = `ethereum:${ETH_ADDRESS}@369`;
const WC_URI =
  "wc:7f6e504bfad60b485450578e05678ed3e8e8c4751d3c6160be17160d63ec90f9@2?relay-protocol=irn&symKey=587d5484ce2a2a6ee3ba1962fdd7e8588e06200c46823bd18fbd67def96ad303";
const LONG_WC_URI = `${WC_URI}&expiryTimestamp=1735689600&methods=eth_sendTransaction,personal_sign,eth_signTypedData_v4,wallet_switchEthereumChain&chains=eip155:1,eip155:369`;
const UTF8_TEXT = "Hello 🌍 — café 日本語 PulseChain ♥";

/**
 * Rasterizes a boolean QR matrix into an RGBA image buffer with configurable
 * module scale, extra white quiet-zone padding, and optional horizontal mirror.
 */
function rasterizeRgba(
  matrix: readonly (readonly boolean[])[],
  opts: {
    scale?: number;
    quietZone?: number;
    bgColor?: number;
    fgColor?: number;
    mirror?: boolean;
    asClamped?: boolean;
  } = {},
): { width: number; height: number; data: Uint8Array | Uint8ClampedArray } {
  const scale = opts.scale ?? 6;
  const quiet = opts.quietZone ?? 4;
  const bg = opts.bgColor ?? 255;
  const fg = opts.fgColor ?? 0;
  const mirror = opts.mirror ?? false;
  const srcSize = matrix.length;
  const modules = srcSize + quiet * 2;
  const side = modules * scale;
  const data = opts.asClamped
    ? new Uint8ClampedArray(side * side * 4)
    : new Uint8Array(side * side * 4);

  for (let py = 0; py < side; py++) {
    const my = Math.floor(py / scale) - quiet;
    const row = my >= 0 && my < srcSize ? matrix[my] : undefined;
    for (let px = 0; px < side; px++) {
      const mxRaw = Math.floor(px / scale) - quiet;
      const mx = mirror ? srcSize - 1 - mxRaw : mxRaw;
      const dark =
        row !== undefined && mx >= 0 && mx < srcSize ? row[mx] : false;
      const color = dark ? fg : bg;
      const offset = (py * side + px) * 4;
      data[offset] = color;
      data[offset + 1] = color;
      data[offset + 2] = color;
      data[offset + 3] = 255;
    }
  }
  return { width: side, height: side, data };
}

/** Verifies the 7x7 ISO/IEC 18004 finder pattern at module origin (ox, oy). */
function assertFinderPattern(
  data: readonly (readonly boolean[])[],
  ox: number,
  oy: number,
): void {
  for (let dy = 0; dy < 7; dy++) {
    for (let dx = 0; dx < 7; dx++) {
      const expected =
        dx === 0 ||
        dx === 6 ||
        dy === 0 ||
        dy === 6 ||
        (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4);
      expect(data[oy + dy]?.[ox + dx]).toBe(expected);
    }
  }
}

describe("@heartdapp/qr encoder + decoder round-trips", () => {
  it("round-trips Ethereum address, EIP-681 URI, WalletConnect v2 URIs, and UTF-8", () => {
    const cases = [
      ETH_ADDRESS,
      EIP681_URI,
      WC_URI,
      LONG_WC_URI,
      UTF8_TEXT,
      "01234567890123456789",
      "HTTPS://HEARTDAPP.COM/PAY?A=1",
      "",
    ];

    for (const value of cases) {
      const qr = encode(value, { ecc: "M", border: 0 });
      expect(qr.size).toBe(21 + 4 * (qr.version - 1));
      expect(qr.data).toHaveLength(qr.size);
      expect(qr.mask).toBeGreaterThanOrEqual(0);
      expect(qr.mask).toBeLessThanOrEqual(7);

      // Finder patterns sit flush at corners when border=0 (required by DottedQr).
      assertFinderPattern(qr.data, 0, 0);
      assertFinderPattern(qr.data, qr.size - 7, 0);
      assertFinderPattern(qr.data, 0, qr.size - 7);

      const image = rasterizeRgba(qr.data, {
        scale: 6,
        quietZone: 4,
        asClamped: true,
      });
      expect(decodeQR(image)).toBe(value);
    }
  });

  it("round-trips all ECC levels (L, M, Q, H) with border=0 and border=2", () => {
    const levels: readonly EccLevel[] = ["L", "M", "Q", "H"];

    for (const ecc of levels) {
      const border0 = encode(EIP681_URI, { ecc, border: 0 });
      const border2 = encode(EIP681_URI, { ecc, border: 2 });

      expect(border2.version).toBe(border0.version);
      expect(border2.size).toBe(border0.size + 4);
      expect(border2.data).toHaveLength(border2.size);

      // Outer 2-module border ring must be light (false).
      for (let i = 0; i < border2.size; i++) {
        expect(border2.data[0]?.[i]).toBe(false);
        expect(border2.data[1]?.[i]).toBe(false);
        expect(border2.data[border2.size - 1]?.[i]).toBe(false);
        expect(border2.data[border2.size - 2]?.[i]).toBe(false);
        expect(border2.data[i]?.[0]).toBe(false);
        expect(border2.data[i]?.[1]).toBe(false);
        expect(border2.data[i]?.[border2.size - 1]).toBe(false);
        expect(border2.data[i]?.[border2.size - 2]).toBe(false);
      }

      // Finder patterns are offset by border=2.
      assertFinderPattern(border2.data, 2, 2);
      assertFinderPattern(border2.data, border2.size - 9, 2);
      assertFinderPattern(border2.data, 2, border2.size - 9);

      // Decode directly from border=2 image (extra quiet zone=2 gives 4 total) and border=0 image.
      expect(
        decodeQR(rasterizeRgba(border0.data, { scale: 5, quietZone: 4 })),
      ).toBe(EIP681_URI);
      expect(
        decodeQR(rasterizeRgba(border2.data, { scale: 5, quietZone: 2 })),
      ).toBe(EIP681_URI);
    }
  });

  it("supports explicit mask (0..7), minVersion/maxVersion, invert, and mirrored frames", () => {
    for (let mask = 0; mask < 8; mask++) {
      const qr = encode(ETH_ADDRESS, { ecc: "M", border: 2, mask });
      expect(qr.mask).toBe(mask);
      expect(decodeQR(rasterizeRgba(qr.data, { scale: 4, quietZone: 2 }))).toBe(
        ETH_ADDRESS,
      );
    }

    // Explicit minVersion forces Version 7+ (tests Golay version bits + tiled decoder path).
    const v7 = encode(ETH_ADDRESS, {
      ecc: "Q",
      border: 2,
      minVersion: 7,
      maxVersion: 7,
    });
    expect(v7.version).toBe(7);
    expect(v7.size).toBe(21 + 4 * 6 + 4);
    expect(decodeQR(rasterizeRgba(v7.data, { scale: 6, quietZone: 2 }))).toBe(
      ETH_ADDRESS,
    );

    // Inverted QR code (light modules on dark background).
    const inverted = encode(ETH_ADDRESS, {
      ecc: "M",
      border: 4,
      invert: true,
    });
    expect(inverted.data[0]?.[0]).toBe(true);
    expect(
      decodeQR(
        rasterizeRgba(inverted.data, {
          scale: 5,
          quietZone: 0,
        }),
      ),
    ).toBe(ETH_ADDRESS);

    // Horizontally mirrored camera frame.
    const normal = encode(EIP681_URI, { ecc: "M", border: 0 });
    expect(
      decodeQR(
        rasterizeRgba(normal.data, { scale: 6, quietZone: 4, mirror: true }),
      ),
    ).toBe(EIP681_URI);
  });

  it("decodes number[] pixel arrays, RGB 3-byte buffers, large camera frames, and corrupted modules via RS", () => {
    const qr = encode(ETH_ADDRESS, { ecc: "H", border: 0 });

    // Plain number[] RGBA buffer (required by ImageInput contract).
    const rgba = rasterizeRgba(qr.data, { scale: 4, quietZone: 4 });
    expect(
      decodeQR({
        width: rgba.width,
        height: rgba.height,
        data: Array.from(rgba.data),
      }),
    ).toBe(ETH_ADDRESS);

    // RGB (3 bytes per pixel) auto-detected without opts.format.
    const rgb = new Uint8Array(rgba.width * rgba.height * 3);
    for (let i = 0, j = 0; i < rgba.data.length; i += 4, j += 3) {
      rgb[j] = rgba.data[i] ?? 0;
      rgb[j + 1] = rgba.data[i + 1] ?? 0;
      rgb[j + 2] = rgba.data[i + 2] ?? 0;
    }
    expect(
      decodeQR({ width: rgba.width, height: rgba.height, data: rgb }),
    ).toBe(ETH_ADDRESS);

    // Large 640x640 camera frame exercising pyramid downsampling + fine luma sampling.
    const large = rasterizeRgba(qr.data, { scale: 12, quietZone: 8 });
    expect(large.width).toBeGreaterThan(300);
    let detectedPoints = false;
    let receivedResultImage = false;
    const opts: DecodeOpts = {
      pointsOnDetect: (points, result) => {
        if (typeof result === "string" && points.bounds.length === 4) {
          detectedPoints = true;
        }
      },
      imageOnResult: (img) => {
        if (img.width === qr.size && img.height === qr.size) {
          receivedResultImage = true;
        }
      },
    };
    expect(decodeQR(large, opts)).toBe(ETH_ADDRESS);
    expect(detectedPoints).toBe(true);
    expect(receivedResultImage).toBe(true);

    // Corrupt a small patch in the data area: ECC H must still recover via Berlekamp-Massey RS.
    const corrupted = qr.data.map((row) => row.slice());
    for (let y = 10; y < 14; y++) {
      const row = corrupted[y];
      if (!row) continue;
      for (let x = 10; x < 14; x++) {
        row[x] = !row[x];
      }
    }
    expect(decodeQR(rasterizeRgba(corrupted, { scale: 6, quietZone: 4 }))).toBe(
      ETH_ADDRESS,
    );
  });

  it("supports encodeQR outputs (raw, svg, ascii) and decodeQRBatch", async () => {
    const raw = encodeQR(ETH_ADDRESS, "raw", { ecc: "M", border: 2 });
    expect(raw.length).toBe(encode(ETH_ADDRESS, { ecc: "M", border: 2 }).size);

    const svg = encodeQR(ETH_ADDRESS, "svg", { ecc: "M", border: 0 });
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg.endsWith("</svg>")).toBe(true);

    const ascii = encodeQR(ETH_ADDRESS, "ascii", { ecc: "L", border: 1 });
    expect(ascii.length).toBeGreaterThan(0);

    const img1 = rasterizeRgba(
      encode(ETH_ADDRESS, { ecc: "M", border: 0 }).data,
      {
        scale: 4,
        quietZone: 4,
      },
    );
    const img2 = rasterizeRgba(
      encode(EIP681_URI, { ecc: "M", border: 0 }).data,
      {
        scale: 4,
        quietZone: 4,
      },
    );
    const batch = await decodeQRBatch([img1, img2], {
      maxSize: { width: 512, height: 512 },
    });
    expect(batch[0]?.[0]).toBe(ETH_ADDRESS);
    expect(batch[1]?.[0]).toBe(EIP681_URI);
  });

  it("preserves demo warning vs burn address matrix size distinction", () => {
    const warning = "This is a demo address. Don't send anything to it.";
    const demoAddress = "0xDe30de30dE30de30de30De30DE30de30DE30dE30";
    const warningQr = encode(warning, { ecc: "M", border: 0 });
    const burnQr = encode(demoAddress, { ecc: "M", border: 0 });
    expect(warningQr.size).not.toBe(burnQr.size);
  });
});

describe("@heartdapp/qr error handling and validation", () => {
  it("rejects oversized inputs and invalid encoder options with RangeError/TypeError", () => {
    // Oversized WalletConnect URI (same test case as apps/web/tests/drawer-wallet.test.ts)
    expect(() =>
      encode(`wc:${"a".repeat(3_000)}`, { ecc: "M", border: 0 }),
    ).toThrow(RangeError);

    // Payload exceeding maxVersion constraint
    expect(() =>
      encode(ETH_ADDRESS, { ecc: "H", minVersion: 1, maxVersion: 1 }),
    ).toThrow(RangeError);

    // Invalid version bounds, mask, border, ecc
    expect(() => encode("hi", { minVersion: 0 })).toThrow(RangeError);
    expect(() => encode("hi", { maxVersion: 41 })).toThrow(RangeError);
    expect(() => encode("hi", { minVersion: 5, maxVersion: 3 })).toThrow(
      RangeError,
    );
    expect(() => encode("hi", { mask: 8 })).toThrow(RangeError);
    expect(() => encode("hi", { mask: -2 })).toThrow(RangeError);
    expect(() => encode("hi", { border: -1 })).toThrow(RangeError);
    expect(() => encode("hi", { ecc: "X" as unknown as EccLevel })).toThrow(
      RangeError,
    );
    expect(() => encode(123 as unknown as string)).toThrow(TypeError);
  });

  it("rejects invalid, empty, blank, and corrupt images cleanly in decodeQR", () => {
    // Empty / zero / negative / huge dimensions
    expect(() =>
      decodeQR({ width: 0, height: 0, data: new Uint8Array(0) }),
    ).toThrow(RangeError);
    expect(() =>
      decodeQR({ width: -10, height: 10, data: new Uint8Array(400) }),
    ).toThrow(RangeError);
    expect(() =>
      decodeQR({ width: 5000, height: 5000, data: new Uint8Array(0) }),
    ).toThrow(RangeError);
    expect(() =>
      decodeQR({ width: 10.5, height: 10, data: new Uint8Array(400) }),
    ).toThrow(TypeError);

    // Mismatched byte length
    expect(() =>
      decodeQR({ width: 32, height: 32, data: new Uint8Array(10) }),
    ).toThrow(RangeError);
    expect(() => decodeQR({ width: 32, height: 32, data: [] })).toThrow(
      RangeError,
    );

    // Invalid data type
    expect(() =>
      decodeQR({
        width: 10,
        height: 10,
        data: "not-bytes" as unknown as Uint8Array,
      }),
    ).toThrow(TypeError);

    // Invalid decoder options
    const dummy = {
      width: 64,
      height: 64,
      data: new Uint8Array(64 * 64 * 4).fill(255),
    };
    expect(() => decodeQR(dummy, { effort: 0 })).toThrow(TypeError);
    expect(() => decodeQR(dummy, { timeLimit: -1 })).toThrow(TypeError);
    expect(() =>
      decodeQR(dummy, { format: "BMP" as unknown as DecodeOpts["format"] }),
    ).toThrow(TypeError);

    // Blank white image (no QR code)
    expect(() => decodeQR(dummy)).toThrow(Error);

    // Solid black image (no QR code)
    expect(() =>
      decodeQR({ width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) }),
    ).toThrow(Error);

    // Deterministic pseudo-random noise image (corrupt / non-QR)
    const noise = new Uint8Array(128 * 128 * 4);
    let seed = 0x12345678;
    for (let i = 0; i < noise.length; i += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const v = seed & 255;
      noise[i] = v;
      noise[i + 1] = v;
      noise[i + 2] = v;
      noise[i + 3] = 255;
    }
    expect(() => decodeQR({ width: 128, height: 128, data: noise })).toThrow(
      Error,
    );
  });

  it("keeps encoder entrypoint strictly isolated from decoder code", () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const encoderSrc = readFileSync(resolve(dir, "../src/index.ts"), "utf8");
    const sharedSrc = readFileSync(resolve(dir, "../src/shared.ts"), "utf8");
    expect(encoderSrc).not.toMatch(/from\s+["']\.\/decode/);
    expect(sharedSrc).not.toMatch(/from\s+["']\.\/decode/);
    expect(sharedSrc).not.toMatch(/from\s+["']\.\/index/);
  });
});
