/** Upstream provenance and cryptographic integrity constants for the vendored ZEVM binary. */
export const ZEVM_UPSTREAM_PACKAGE = "@evmts/zevm";
export const ZEVM_UPSTREAM_VERSION = "0.2.0";
export const ZEVM_WASM_BYTE_LENGTH = 1_944_001;
export const ZEVM_WASM_SHA256 =
  "9f1a1ae04fded46a3829ec51aff083ae183ea85984d5dfa284832f5f4dd5144f";

/** Computes the lowercase hex SHA-256 digest of a binary buffer using Web Crypto. */
export async function sha256Hex(source: BufferSource): Promise<string> {
  const bytes =
    source instanceof ArrayBuffer
      ? new Uint8Array(source)
      : new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  // Copy into a fresh ArrayBuffer so SharedArrayBuffer-backed views also satisfy SubtleCrypto.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
  const view = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < view.length; i += 1) {
    hex += (view[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

/** Verifies that a ZEVM WASM buffer matches the pinned SHA-256 digest and exact byte length. */
export async function verifyZevmWasmIntegrity(
  source: BufferSource,
): Promise<boolean> {
  if (source.byteLength !== ZEVM_WASM_BYTE_LENGTH) return false;
  return (await sha256Hex(source)) === ZEVM_WASM_SHA256;
}
