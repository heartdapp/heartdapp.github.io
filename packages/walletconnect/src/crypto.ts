import { chacha20poly1305 } from "@noble/ciphers/chacha";
import { ed25519, x25519 } from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex, hexToBytes, randomBytes } from "@noble/hashes/utils";

export const ENVELOPE_TYPE_0 = 0 as const;
export const ENVELOPE_TYPE_1 = 1 as const;
export const DEFAULT_RELAY_JWT_TTL_SECONDS = 86_400;

const KEY_LENGTH_BYTES = 32;
const IV_LENGTH_BYTES = 12;
const POLY1305_TAG_BYTES = 16;
const ED25519_SIGNATURE_BYTES = 64;
const MULTICODEC_ED25519_PREFIX = new Uint8Array([0xed, 0x01]);
const DID_KEY_PREFIX = "did:key:z";

const BASE58_ALPHABET =
  "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE58_ALPHABET.length; i += 1) {
    table[BASE58_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const HEX_PATTERN = /^[0-9a-f]+$/i;

export interface Ed25519KeyPair {
  seed: Uint8Array;
  publicKey: Uint8Array;
}

export interface X25519KeyPair {
  privateKey: string;
  publicKey: string;
}

export interface RelayJwtHeader {
  alg: "EdDSA";
  typ: "JWT";
}

export interface RelayJwtPayload {
  iss: string;
  sub: string;
  aud: string;
  iat: number;
  exp: number;
}

export interface DecodedRelayJwt {
  header: RelayJwtHeader;
  payload: RelayJwtPayload;
  signature: Uint8Array;
  signingInput: Uint8Array;
}

export type EnvelopeHeader =
  | { type: typeof ENVELOPE_TYPE_0 }
  | { type: typeof ENVELOPE_TYPE_1; senderPublicKey: string };

export type ResolveSymKey = (
  header: EnvelopeHeader,
) => string | undefined | Promise<string | undefined>;

export interface DecodedEnvelope {
  type: typeof ENVELOPE_TYPE_0 | typeof ENVELOPE_TYPE_1;
  senderPublicKey?: string;
  payload: string;
}

export interface PairingUriParams {
  topic: string;
  symKey: string;
  relayProtocol?: string;
  expiryTimestamp?: number;
  methods?: string[];
}

export interface ParsedPairingUri {
  protocol: "wc";
  topic: string;
  version: number;
  symKey: string;
  relayProtocol: string;
  expiryTimestamp?: number;
  methods?: string[];
}

function concatBytes(...chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

export function isHex(value: unknown, expectedBytes?: number): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length % 2 !== 0
  ) {
    return false;
  }
  if (expectedBytes !== undefined && value.length !== expectedBytes * 2) {
    return false;
  }
  return HEX_PATTERN.test(value);
}

function assertHexBytes(
  value: string,
  expectedBytes: number,
  label: string,
): Uint8Array {
  if (!isHex(value, expectedBytes)) {
    throw new Error(
      `Invalid ${label}: expected ${expectedBytes * 2} hex characters`,
    );
  }
  return hexToBytes(value);
}

/** Encodes bytes to standard padded Base64 (`+`, `/`, `=`). */
export function encodeBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >>> 18) & 0x3f];
    out += BASE64_ALPHABET[(triple >>> 12) & 0x3f];
    out += hasB1 ? BASE64_ALPHABET[(triple >>> 6) & 0x3f] : "=";
    out += hasB2 ? BASE64_ALPHABET[triple & 0x3f] : "=";
  }
  return out;
}

/** Strictly decodes standard padded Base64 (`+`, `/`, `=`). */
export function decodeBase64(input: string): Uint8Array {
  if (typeof input !== "string") {
    throw new Error("Base64 input must be a string");
  }
  if (input.length === 0) return new Uint8Array(0);
  if (input.length % 4 !== 0) {
    throw new Error("Invalid Base64 length");
  }

  let padding = 0;
  if (input.endsWith("==")) padding = 2;
  else if (input.endsWith("=")) padding = 1;

  const outLength = (input.length / 4) * 3 - padding;
  const out = new Uint8Array(outLength);
  let outIndex = 0;

  for (let i = 0; i < input.length; i += 4) {
    const isLast = i + 4 === input.length;
    const c0 = input.charCodeAt(i);
    const c1 = input.charCodeAt(i + 1);
    const c2 = input.charCodeAt(i + 2);
    const c3 = input.charCodeAt(i + 3);

    const v0 = c0 < 128 ? (BASE64_LOOKUP[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (BASE64_LOOKUP[c1] ?? -1) : -1;
    const v2 =
      isLast && padding === 2 ? 0 : c2 < 128 ? (BASE64_LOOKUP[c2] ?? -1) : -1;
    const v3 =
      isLast && padding >= 1 ? 0 : c3 < 128 ? (BASE64_LOOKUP[c3] ?? -1) : -1;

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error("Invalid Base64 character");
    }
    if (isLast && padding === 2 && (v1 & 0x0f) !== 0) {
      throw new Error("Non-canonical Base64 trailing bits");
    }
    if (isLast && padding === 1 && (v2 & 0x03) !== 0) {
      throw new Error("Non-canonical Base64 trailing bits");
    }

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIndex++] = (triple >>> 16) & 0xff;
    if (outIndex < outLength) out[outIndex++] = (triple >>> 8) & 0xff;
    if (outIndex < outLength) out[outIndex++] = triple & 0xff;
  }

  return out;
}

/** Encodes bytes to unpadded Base64URL (`-`, `_`, no `=`). */
export function encodeBase64Url(bytes: Uint8Array): string {
  return encodeBase64(bytes)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** Strictly decodes unpadded Base64URL (`-`, `_`). */
export function decodeBase64Url(input: string): Uint8Array {
  if (typeof input !== "string") {
    throw new Error("Base64URL input must be a string");
  }
  if (input.length === 0) return new Uint8Array(0);
  if (/[+/=]/.test(input) || input.length % 4 === 1) {
    throw new Error("Invalid Base64URL encoding");
  }
  const pad = (4 - (input.length % 4)) % 4;
  const standard = `${input.replaceAll("-", "+").replaceAll("_", "/")}${"=".repeat(pad)}`;
  return decodeBase64(standard);
}

/** Encodes bytes using Bitcoin Base58 (base58btc). */
export function encodeBase58Btc(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) {
    leadingZeros += 1;
  }

  const size = Math.floor(((bytes.length - leadingZeros) * 138) / 100) + 1;
  const b58 = new Uint8Array(size);
  let length = 0;

  for (let i = leadingZeros; i < bytes.length; i += 1) {
    let carry = bytes[i] ?? 0;
    let j = 0;
    for (
      let it = size - 1;
      (carry !== 0 || j < length) && it >= 0;
      it -= 1, j += 1
    ) {
      carry += 256 * (b58[it] ?? 0);
      b58[it] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    length = j;
  }

  let start = size - length;
  while (start < size && b58[start] === 0) start += 1;

  let result = "1".repeat(leadingZeros);
  for (let i = start; i < size; i += 1) {
    result += BASE58_ALPHABET[b58[i] ?? 0] ?? "";
  }
  return result;
}

/** Strictly decodes Bitcoin Base58 (base58btc). */
export function decodeBase58Btc(input: string): Uint8Array {
  if (typeof input !== "string") {
    throw new Error("Base58 input must be a string");
  }
  if (input.length === 0) return new Uint8Array(0);

  let leadingOnes = 0;
  while (leadingOnes < input.length && input[leadingOnes] === "1") {
    leadingOnes += 1;
  }

  const size = Math.floor(((input.length - leadingOnes) * 733) / 1000) + 1;
  const b256 = new Uint8Array(size);
  let length = 0;

  for (let i = leadingOnes; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    const digit = code < 128 ? (BASE58_LOOKUP[code] ?? -1) : -1;
    if (digit < 0) {
      throw new Error(`Invalid Base58 character at index ${i}`);
    }
    let carry = digit;
    let j = 0;
    for (
      let it = size - 1;
      (carry !== 0 || j < length) && it >= 0;
      it -= 1, j += 1
    ) {
      carry += 58 * (b256[it] ?? 0);
      b256[it] = carry & 0xff;
      carry >>>= 8;
    }
    length = j;
  }

  let start = size - length;
  while (start < size && b256[start] === 0) start += 1;

  const out = new Uint8Array(leadingOnes + (size - start));
  out.set(b256.subarray(start), leadingOnes);
  return out;
}

/** Generates an Ed25519 keypair from a 32-byte seed (or fresh CSPRNG bytes). */
export function generateEd25519KeyPair(seed?: Uint8Array): Ed25519KeyPair {
  const secretSeed = seed
    ? Uint8Array.from(seed)
    : randomBytes(KEY_LENGTH_BYTES);
  if (secretSeed.length !== KEY_LENGTH_BYTES) {
    throw new Error(
      `Invalid Ed25519 seed length: expected ${KEY_LENGTH_BYTES}, got ${secretSeed.length}`,
    );
  }
  const publicKey = ed25519.getPublicKey(secretSeed);
  return { seed: secretSeed, publicKey };
}

/** Encodes a 32-byte Ed25519 public key as a W3C `did:key:z...` identifier. */
export function encodeDidKey(publicKey: Uint8Array): string {
  if (publicKey.length !== KEY_LENGTH_BYTES) {
    throw new Error(
      `Invalid Ed25519 public key length: expected ${KEY_LENGTH_BYTES}, got ${publicKey.length}`,
    );
  }
  const multicodec = concatBytes(MULTICODEC_ED25519_PREFIX, publicKey);
  return `${DID_KEY_PREFIX}${encodeBase58Btc(multicodec)}`;
}

/** Decodes a W3C Ed25519 `did:key:z...` identifier to its raw 32-byte public key. */
export function decodeDidKey(did: string): Uint8Array {
  if (typeof did !== "string" || !did.startsWith(DID_KEY_PREFIX)) {
    throw new Error('Issuer must be a multibase "did:key:z" DID');
  }
  const decoded = decodeBase58Btc(did.slice(DID_KEY_PREFIX.length));
  if (
    decoded.length !== MULTICODEC_ED25519_PREFIX.length + KEY_LENGTH_BYTES ||
    decoded[0] !== MULTICODEC_ED25519_PREFIX[0] ||
    decoded[1] !== MULTICODEC_ED25519_PREFIX[1]
  ) {
    throw new Error(
      "Issuer must encode a 32-byte Ed25519 multicodec public key",
    );
  }
  return decoded.slice(2);
}

/** Signs a WalletConnect v2 Relay Auth JWT (`alg: "EdDSA"`, `typ: "JWT"`, `did:key` `iss`). */
export function signRelayJwt(
  keypair: Ed25519KeyPair,
  aud: string,
  sub: string,
  ttlSeconds = DEFAULT_RELAY_JWT_TTL_SECONDS,
  iatSeconds = Math.floor(Date.now() / 1000),
): string {
  if (keypair.seed.length !== KEY_LENGTH_BYTES) {
    throw new Error("Invalid Ed25519 keypair seed length");
  }
  if (!aud) throw new Error("JWT audience (aud) must be non-empty");
  if (!sub) throw new Error("JWT subject (sub) must be non-empty");
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new Error("JWT ttlSeconds must be a positive integer");
  }
  if (!Number.isSafeInteger(iatSeconds) || iatSeconds < 0) {
    throw new Error("JWT iatSeconds must be a non-negative integer");
  }

  const header: RelayJwtHeader = { alg: "EdDSA", typ: "JWT" };
  const payload: RelayJwtPayload = {
    iss: encodeDidKey(keypair.publicKey),
    sub,
    aud,
    iat: iatSeconds,
    exp: iatSeconds + ttlSeconds,
  };

  const encodedHeader = encodeBase64Url(
    UTF8_ENCODER.encode(JSON.stringify(header)),
  );
  const encodedPayload = encodeBase64Url(
    UTF8_ENCODER.encode(JSON.stringify(payload)),
  );
  const signingInput = UTF8_ENCODER.encode(
    `${encodedHeader}.${encodedPayload}`,
  );
  const signature = ed25519.sign(signingInput, keypair.seed);
  return `${encodedHeader}.${encodedPayload}.${encodeBase64Url(signature)}`;
}

/** Decodes a WalletConnect v2 Relay Auth JWT without verifying its signature. */
export function decodeRelayJwt(jwt: string): DecodedRelayJwt {
  if (typeof jwt !== "string") {
    throw new Error("JWT must be a string");
  }
  const parts = jwt.split(".");
  if (parts.length !== 3) {
    throw new Error("JWT must consist of 3 dot-separated segments");
  }
  const [headerPart, payloadPart, signaturePart] = parts as [
    string,
    string,
    string,
  ];
  const header = JSON.parse(
    UTF8_DECODER.decode(decodeBase64Url(headerPart)),
  ) as RelayJwtHeader;
  const payload = JSON.parse(
    UTF8_DECODER.decode(decodeBase64Url(payloadPart)),
  ) as RelayJwtPayload;
  const signature = decodeBase64Url(signaturePart);
  if (signature.length !== ED25519_SIGNATURE_BYTES) {
    throw new Error("Invalid Ed25519 signature length");
  }
  const signingInput = UTF8_ENCODER.encode(`${headerPart}.${payloadPart}`);
  return { header, payload, signature, signingInput };
}

/** Verifies a WalletConnect v2 Relay Auth JWT header, `did:key` issuer, and Ed25519 signature. */
export function verifyRelayJwt(jwt: string): boolean {
  try {
    const { header, payload, signature, signingInput } = decodeRelayJwt(jwt);
    if (header.alg !== "EdDSA" || header.typ !== "JWT") return false;
    if (typeof payload.iss !== "string") return false;
    const publicKey = decodeDidKey(payload.iss);
    return ed25519.verify(signature, signingInput, publicKey);
  } catch {
    return false;
  }
}

/** Generates a random 32-byte symmetric key as 64 lowercase hex characters. */
export function generateSymKey(): string {
  return bytesToHex(randomBytes(KEY_LENGTH_BYTES));
}

/** Generates a fresh X25519 keypair encoded as 64-char hex strings. */
export function generateX25519KeyPair(): X25519KeyPair {
  const privateKey = x25519.utils.randomPrivateKey();
  const publicKey = x25519.getPublicKey(privateKey);
  return {
    privateKey: bytesToHex(privateKey),
    publicKey: bytesToHex(publicKey),
  };
}

/**
 * Derives a 32-byte symmetric key via X25519 ECDH + HKDF-SHA256 (empty salt & info),
 * matching the WalletConnect v2 specification.
 */
export function deriveSymKey(
  privateKeyHex: string,
  peerPublicKeyHex: string,
): string {
  const privateKey = assertHexBytes(
    privateKeyHex,
    KEY_LENGTH_BYTES,
    "X25519 privateKey",
  );
  const peerPublicKey = assertHexBytes(
    peerPublicKeyHex,
    KEY_LENGTH_BYTES,
    "X25519 peerPublicKey",
  );
  const sharedSecret = x25519.getSharedSecret(privateKey, peerPublicKey);
  let nonZero = 0;
  for (let i = 0; i < sharedSecret.length; i += 1) {
    nonZero |= sharedSecret[i] ?? 0;
  }
  if (nonZero === 0) {
    throw new Error("X25519 shared secret is all zeros (low-order peer key)");
  }
  const symKey = hkdf(
    sha256,
    sharedSecret,
    undefined,
    undefined,
    KEY_LENGTH_BYTES,
  );
  return bytesToHex(symKey);
}

/** Derives a WalletConnect v2 topic (`sha256(symKeyBytes)` hex) from a 32-byte hex symmetric key. */
export function topicFromSymKey(symKeyHex: string): string {
  const symKeyBytes = assertHexBytes(symKeyHex, KEY_LENGTH_BYTES, "symKey");
  return bytesToHex(sha256(symKeyBytes));
}

/** Computes SHA-256 hex digest of a UTF-8 message string (used for relay message deduplication). */
export function hashMessage(message: string): string {
  return bytesToHex(sha256(UTF8_ENCODER.encode(message)));
}

/**
 * Encrypts a UTF-8 payload into a WalletConnect v2 Type 0 envelope:
 * `base64(0x00 || iv[12] || chacha20poly1305(symKey, iv, payload))`
 */
export function encodeEnvelopeType0(
  symKeyHex: string,
  payload: string,
  ivHex?: string,
): string {
  const symKey = assertHexBytes(symKeyHex, KEY_LENGTH_BYTES, "symKey");
  const iv =
    ivHex !== undefined
      ? assertHexBytes(ivHex, IV_LENGTH_BYTES, "iv")
      : randomBytes(IV_LENGTH_BYTES);
  const plaintext = UTF8_ENCODER.encode(payload);
  const sealed = chacha20poly1305(symKey, iv).encrypt(plaintext);
  return encodeBase64(
    concatBytes(new Uint8Array([ENVELOPE_TYPE_0]), iv, sealed),
  );
}

/**
 * Encrypts a UTF-8 payload into a WalletConnect v2 Type 1 envelope:
 * `base64(0x01 || senderPublicKey[32] || iv[12] || chacha20poly1305(symKey, iv, payload))`
 */
export function encodeEnvelopeType1(
  symKeyHex: string,
  senderPublicKeyHex: string,
  payload: string,
  ivHex?: string,
): string {
  const symKey = assertHexBytes(symKeyHex, KEY_LENGTH_BYTES, "symKey");
  const senderPublicKey = assertHexBytes(
    senderPublicKeyHex,
    KEY_LENGTH_BYTES,
    "senderPublicKey",
  );
  const iv =
    ivHex !== undefined
      ? assertHexBytes(ivHex, IV_LENGTH_BYTES, "iv")
      : randomBytes(IV_LENGTH_BYTES);
  const plaintext = UTF8_ENCODER.encode(payload);
  const sealed = chacha20poly1305(symKey, iv).encrypt(plaintext);
  return encodeBase64(
    concatBytes(new Uint8Array([ENVELOPE_TYPE_1]), senderPublicKey, iv, sealed),
  );
}

/** Inspects the unencrypted envelope header (type byte and optional Type 1 sender public key). */
export function inspectEnvelope(base64Message: string): EnvelopeHeader {
  const bytes = decodeBase64(base64Message);
  if (bytes.length < 1) {
    throw new Error("Envelope is empty");
  }
  const type = bytes[0];
  if (type === ENVELOPE_TYPE_0) {
    if (bytes.length < 1 + IV_LENGTH_BYTES + POLY1305_TAG_BYTES) {
      throw new Error("Type 0 envelope is too short");
    }
    return { type: ENVELOPE_TYPE_0 };
  }
  if (type === ENVELOPE_TYPE_1) {
    if (
      bytes.length <
      1 + KEY_LENGTH_BYTES + IV_LENGTH_BYTES + POLY1305_TAG_BYTES
    ) {
      throw new Error("Type 1 envelope is too short");
    }
    const senderPublicKey = bytesToHex(bytes.subarray(1, 1 + KEY_LENGTH_BYTES));
    return { type: ENVELOPE_TYPE_1, senderPublicKey };
  }
  throw new Error(`Unsupported envelope type: ${String(type)}`);
}

/** Decodes and authenticates a WalletConnect v2 Type 0 or Type 1 envelope. */
export async function decodeEnvelope(
  base64Message: string,
  resolveSymKey: ResolveSymKey,
): Promise<DecodedEnvelope> {
  const bytes = decodeBase64(base64Message);
  if (bytes.length < 1) {
    throw new Error("Envelope is empty");
  }

  const type = bytes[0];
  let header: EnvelopeHeader;
  let iv: Uint8Array;
  let sealed: Uint8Array;

  if (type === ENVELOPE_TYPE_0) {
    const ivStart = 1;
    const sealedStart = ivStart + IV_LENGTH_BYTES;
    if (bytes.length < sealedStart + POLY1305_TAG_BYTES) {
      throw new Error("Type 0 envelope is too short");
    }
    header = { type: ENVELOPE_TYPE_0 };
    iv = bytes.subarray(ivStart, sealedStart);
    sealed = bytes.subarray(sealedStart);
  } else if (type === ENVELOPE_TYPE_1) {
    const pkStart = 1;
    const ivStart = pkStart + KEY_LENGTH_BYTES;
    const sealedStart = ivStart + IV_LENGTH_BYTES;
    if (bytes.length < sealedStart + POLY1305_TAG_BYTES) {
      throw new Error("Type 1 envelope is too short");
    }
    const senderPublicKey = bytesToHex(bytes.subarray(pkStart, ivStart));
    header = { type: ENVELOPE_TYPE_1, senderPublicKey };
    iv = bytes.subarray(ivStart, sealedStart);
    sealed = bytes.subarray(sealedStart);
  } else {
    throw new Error(`Unsupported envelope type: ${String(type)}`);
  }

  const symKeyHex = await resolveSymKey(header);
  if (!symKeyHex) {
    throw new Error("No symmetric key available to decrypt envelope");
  }
  const symKey = assertHexBytes(symKeyHex, KEY_LENGTH_BYTES, "symKey");
  const plaintext = chacha20poly1305(symKey, iv).decrypt(sealed);
  const payload = UTF8_DECODER.decode(plaintext);

  return header.type === ENVELOPE_TYPE_1
    ? {
        type: ENVELOPE_TYPE_1,
        senderPublicKey: header.senderPublicKey,
        payload,
      }
    : { type: ENVELOPE_TYPE_0, payload };
}

/** Formats a WalletConnect v2 pairing URI (`wc:<topic>@2?...`) with alphabetically sorted query params. */
export function formatPairingUri(params: PairingUriParams): string {
  assertHexBytes(params.topic, KEY_LENGTH_BYTES, "topic");
  assertHexBytes(params.symKey, KEY_LENGTH_BYTES, "symKey");
  const relayProtocol = params.relayProtocol ?? "irn";
  if (!relayProtocol) {
    throw new Error("relayProtocol must be non-empty");
  }

  const entries: Array<[string, string]> = [
    ["relay-protocol", relayProtocol],
    ["symKey", params.symKey],
  ];
  if (params.expiryTimestamp !== undefined) {
    if (
      !Number.isSafeInteger(params.expiryTimestamp) ||
      params.expiryTimestamp <= 0
    ) {
      throw new Error("expiryTimestamp must be a positive integer");
    }
    entries.push(["expiryTimestamp", String(params.expiryTimestamp)]);
  }
  if (params.methods && params.methods.length > 0) {
    entries.push(["methods", params.methods.join(",")]);
  }

  entries.sort(([a], [b]) => a.localeCompare(b));
  const query = new URLSearchParams();
  for (const [key, value] of entries) {
    query.append(key, value);
  }
  return `wc:${params.topic}@2?${query.toString()}`;
}

/** Parses and validates a WalletConnect v2 pairing URI (`wc:<topic>@2?...`). */
export function parsePairingUri(uri: string): ParsedPairingUri {
  if (typeof uri !== "string" || !uri.startsWith("wc:")) {
    throw new Error("Pairing URI must start with 'wc:'");
  }
  const withoutScheme = uri.startsWith("wc://") ? uri.slice(5) : uri.slice(3);
  const queryIdx = withoutScheme.indexOf("?");
  if (queryIdx === -1) {
    throw new Error("Pairing URI is missing query parameters");
  }
  const authority = withoutScheme.slice(0, queryIdx);
  const atIdx = authority.indexOf("@");
  if (atIdx === -1) {
    throw new Error("Pairing URI is missing '@version'");
  }
  const topic = authority.slice(0, atIdx);
  const versionStr = authority.slice(atIdx + 1);
  if (!/^\d+$/.test(versionStr)) {
    throw new Error("Pairing URI version must be numeric");
  }
  const version = Number.parseInt(versionStr, 10);
  if (version !== 2) {
    throw new Error(`Unsupported WalletConnect URI version: ${version}`);
  }
  assertHexBytes(topic, KEY_LENGTH_BYTES, "topic");

  const query = new URLSearchParams(withoutScheme.slice(queryIdx + 1));
  const symKey = query.get("symKey") ?? "";
  assertHexBytes(symKey, KEY_LENGTH_BYTES, "symKey");

  const relayProtocol = query.get("relay-protocol") ?? "";
  if (!relayProtocol) {
    throw new Error("Pairing URI is missing 'relay-protocol'");
  }

  const expiryRaw = query.get("expiryTimestamp");
  let expiryTimestamp: number | undefined;
  if (expiryRaw !== null) {
    if (!/^\d+$/.test(expiryRaw)) {
      throw new Error("Pairing URI 'expiryTimestamp' must be an integer");
    }
    expiryTimestamp = Number.parseInt(expiryRaw, 10);
  }

  const methodsRaw = query.get("methods");
  const methods =
    methodsRaw && methodsRaw.length > 0 ? methodsRaw.split(",") : undefined;

  return {
    protocol: "wc",
    topic,
    version,
    symKey,
    relayProtocol,
    ...(expiryTimestamp !== undefined ? { expiryTimestamp } : {}),
    ...(methods !== undefined ? { methods } : {}),
  };
}
