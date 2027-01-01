const AES_GCM_IV_BYTES = 12;
const HEX_PATTERN = /^[0-9a-fA-F]+$/;

export type KeyType = "public" | "private";

export interface EncryptedData {
  iv: Uint8Array<ArrayBuffer>;
  cipherText: ArrayBuffer;
}

export interface EncryptedDataInput {
  iv: ArrayBuffer | ArrayBufferView;
  cipherText: ArrayBuffer | ArrayBufferView;
}

function getCrypto(): Crypto {
  const webCrypto = globalThis.crypto;
  if (!webCrypto?.subtle) {
    throw new Error(
      "WebCrypto SubtleCrypto is unavailable in this environment",
    );
  }
  return webCrypto;
}

function toUint8Array(
  input: ArrayBuffer | ArrayBufferView,
): Uint8Array<ArrayBuffer> {
  if (ArrayBuffer.isView(input)) {
    const copy = new Uint8Array(input.byteLength);
    copy.set(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    return copy;
  }
  const copy = new Uint8Array(input.byteLength);
  copy.set(new Uint8Array(input));
  return copy;
}

function isBinaryBuffer(
  value: unknown,
): value is ArrayBuffer | ArrayBufferView {
  if (ArrayBuffer.isView(value)) return true;
  if (value instanceof ArrayBuffer) return true;
  return Object.prototype.toString.call(value) === "[object ArrayBuffer]";
}

export function uint8ArrayToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export function hexStringToUint8Array(
  hexString: string,
): Uint8Array<ArrayBuffer> {
  if (
    typeof hexString !== "string" ||
    hexString.length === 0 ||
    hexString.length % 2 !== 0 ||
    !HEX_PATTERN.test(hexString)
  ) {
    throw new Error("Invalid hexadecimal key encoding");
  }
  const bytes = new Uint8Array(hexString.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hexString.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Generates an extractable P-256 ECDH key pair for Coinbase Smart Wallet popup sessions.
 */
export async function generateKeyPair(): Promise<CryptoKeyPair> {
  const { subtle } = getCrypto();
  return subtle.generateKey(
    {
      name: "ECDH",
      namedCurve: "P-256",
    },
    true,
    ["deriveKey"],
  );
}

/**
 * Derives a shared non-extractable AES-256-GCM key via P-256 ECDH, matching the
 * wire protocol expected by `https://keys.coinbase.com/connect` (`@coinbase/wallet-sdk` `util/cipher.js`).
 */
export async function deriveSharedSecret(
  ownPrivateKey: CryptoKey,
  peerPublicKey: CryptoKey,
): Promise<CryptoKey> {
  const { subtle } = getCrypto();
  return subtle.deriveKey(
    {
      name: "ECDH",
      public: peerPublicKey,
    },
    ownPrivateKey,
    {
      name: "AES-GCM",
      length: 256,
    },
    false,
    ["encrypt", "decrypt"],
  );
}

function getKeyFormat(keyType: KeyType): "spki" | "pkcs8" {
  return keyType === "public" ? "spki" : "pkcs8";
}

export async function exportKeyToHexString(
  type: KeyType,
  key: CryptoKey,
): Promise<string> {
  const { subtle } = getCrypto();
  const exported = await subtle.exportKey(getKeyFormat(type), key);
  return uint8ArrayToHex(new Uint8Array(exported));
}

export async function importKeyFromHexString(
  type: KeyType,
  hexString: string,
): Promise<CryptoKey> {
  const { subtle } = getCrypto();
  const keyBytes = hexStringToUint8Array(hexString);
  return subtle.importKey(
    getKeyFormat(type),
    keyBytes,
    {
      name: "ECDH",
      namedCurve: "P-256",
    },
    true,
    type === "private" ? ["deriveKey"] : [],
  );
}

export async function encrypt(
  sharedSecret: CryptoKey,
  plainText: string,
): Promise<EncryptedData> {
  const webCrypto = getCrypto();
  const iv = webCrypto.getRandomValues(new Uint8Array(AES_GCM_IV_BYTES));
  const encoded = new TextEncoder().encode(plainText);
  const cipherText = await webCrypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
    },
    sharedSecret,
    encoded,
  );
  return { iv, cipherText };
}

export async function decrypt(
  sharedSecret: CryptoKey,
  encrypted: EncryptedDataInput,
): Promise<string> {
  if (
    !encrypted ||
    typeof encrypted !== "object" ||
    !isBinaryBuffer(encrypted.iv) ||
    !isBinaryBuffer(encrypted.cipherText)
  ) {
    throw new Error("Invalid encrypted payload");
  }
  const iv = toUint8Array(encrypted.iv);
  if (iv.byteLength !== AES_GCM_IV_BYTES) {
    throw new Error(
      `Invalid AES-GCM IV length: expected ${AES_GCM_IV_BYTES} bytes`,
    );
  }
  const cipherText = toUint8Array(encrypted.cipherText);
  if (cipherText.byteLength === 0) {
    throw new Error("Invalid empty AES-GCM ciphertext");
  }
  const { subtle } = getCrypto();
  const plainBuffer = await subtle.decrypt(
    {
      name: "AES-GCM",
      iv,
    },
    sharedSecret,
    cipherText,
  );
  return new TextDecoder().decode(plainBuffer);
}

export async function encryptContent(
  content: unknown,
  sharedSecret: CryptoKey,
): Promise<EncryptedData> {
  const serialized = JSON.stringify(content, (_, value: unknown) => {
    if (!(value instanceof Error)) return value;
    const code = (value as { code?: unknown }).code;
    return {
      ...(typeof code === "number" ? { code } : {}),
      message: value.message,
    };
  });
  return encrypt(sharedSecret, serialized);
}

export async function decryptContent<T = unknown>(
  encryptedData: EncryptedDataInput,
  sharedSecret: CryptoKey,
): Promise<T> {
  const plainText = await decrypt(sharedSecret, encryptedData);
  return JSON.parse(plainText) as T;
}
