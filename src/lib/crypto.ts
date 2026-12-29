// Unambiguous uppercase alphanumeric alphabet (no 0/O or 1/I confusion)
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const PBKDF2_ITERATIONS = 120_000;

export function generateSessionCode(length = 8): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let raw = '';
  for (let i = 0; i < length; i++) {
    raw += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return formatSessionCode(raw);
}

export function normalizeSessionCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function formatSessionCode(input: string): string {
  const clean = normalizeSessionCode(input);
  if (clean.length <= 4) return clean;
  if (clean.length <= 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}-${clean.slice(8, 16)}`;
}

export function generateSaltB64(): string {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return bytesToBase64(salt);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function deriveSessionLookupToken(code: string): Promise<string> {
  const normalized = normalizeSessionCode(code);
  const data = new TextEncoder().encode(`void-drop-session-v2:${normalized}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

export async function deriveSessionKey(code: string, saltB64: string): Promise<CryptoKey> {
  const normalized = normalizeSessionCode(code);
  const salt = base64ToBytes(saltB64);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(normalized),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptBytes(
  key: CryptoKey,
  plain: ArrayBuffer | Uint8Array
): Promise<{ cipher: Uint8Array; ivB64: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const buffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    plain as BufferSource
  );
  return { cipher: new Uint8Array(buffer), ivB64: bytesToBase64(iv) };
}

export async function decryptBytes(
  key: CryptoKey,
  cipher: ArrayBuffer | Uint8Array,
  ivB64: string
): Promise<Uint8Array> {
  const iv = base64ToBytes(ivB64);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: iv as BufferSource },
    key,
    cipher as BufferSource
  );
  return new Uint8Array(plain);
}

export async function encryptText(
  key: CryptoKey,
  text: string
): Promise<{ cipher: Uint8Array; ivB64: string; plainSize: number }> {
  const encoded = new TextEncoder().encode(text);
  const { cipher, ivB64 } = await encryptBytes(key, encoded);
  return { cipher, ivB64, plainSize: encoded.byteLength };
}

export async function decryptText(
  key: CryptoKey,
  cipher: ArrayBuffer | Uint8Array,
  ivB64: string
): Promise<string> {
  const plainBytes = await decryptBytes(key, cipher, ivB64);
  return new TextDecoder().decode(plainBytes);
}

export async function encryptFileMeta(
  key: CryptoKey,
  meta: { name: string; size: number; type: string }
): Promise<{ metaCipherB64: string; metaIv: string }> {
  const encoded = new TextEncoder().encode(JSON.stringify(meta));
  const { cipher, ivB64 } = await encryptBytes(key, encoded);
  return { metaCipherB64: bytesToBase64(cipher), metaIv: ivB64 };
}

export async function decryptFileMeta(
  key: CryptoKey,
  metaCipherB64: string,
  metaIv: string
): Promise<{ name: string; size: number; type: string }> {
  const plain = await decryptBytes(key, base64ToBytes(metaCipherB64), metaIv);
  return JSON.parse(new TextDecoder().decode(plain)) as {
    name: string;
    size: number;
    type: string;
  };
}

export function encodeMetaHeader(obj: Record<string, unknown>): string {
  const utf8 = new TextEncoder().encode(JSON.stringify(obj));
  return bytesToBase64(utf8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  return `${value >= 100 || exp === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[exp]}`;
}

export function formatTimeRemaining(isoExpiresAt: string): string {
  const diffMs = Date.parse(isoExpiresAt) - Date.now();
  if (diffMs <= 0) return 'Expired';
  const totalSeconds = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) return `${days}d ${hours}h left`;
  if (hours > 0) return `${hours}h ${minutes}m left`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s left`;
  return `${seconds}s left`;
}
