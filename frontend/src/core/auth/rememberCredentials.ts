const REMEMBER_STORAGE_KEY = 'ai-draw-remembered-login';
const MAX_USERNAME_LEN = 64;
const MAX_PASSWORD_LEN = 72;

interface StoredRememberPayload {
  v: 1;
  n: string;
  u: string;
  p: string;
}

export interface RememberedCredentials {
  username: string;
  password: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function maskBytes(input: Uint8Array, nonce: Uint8Array): Uint8Array {
  const out = new Uint8Array(input.length);
  for (let i = 0; i < input.length; i += 1) {
    const k = nonce[i % nonce.length] ^ ((i * 31 + 17) & 0xff);
    out[i] = input[i] ^ k;
  }
  return out;
}

function randomNonce(length = 16): Uint8Array {
  const nonce = new Uint8Array(length);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(nonce);
    return nonce;
  }
  for (let i = 0; i < length; i += 1) {
    nonce[i] = Math.floor(Math.random() * 256);
  }
  return nonce;
}

export function loadRememberedCredentials(): RememberedCredentials | null {
  try {
    const raw = globalThis.localStorage?.getItem(REMEMBER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredRememberPayload> | null;
    if (
      !parsed
      || parsed.v !== 1
      || typeof parsed.n !== 'string'
      || typeof parsed.u !== 'string'
      || typeof parsed.p !== 'string'
    ) {
      globalThis.localStorage?.removeItem(REMEMBER_STORAGE_KEY);
      return null;
    }
    const nonce = base64ToBytes(parsed.n);
    if (nonce.length < 8 || nonce.length > 64) {
      globalThis.localStorage?.removeItem(REMEMBER_STORAGE_KEY);
      return null;
    }
    const decoder = new TextDecoder();
    const username = decoder.decode(maskBytes(base64ToBytes(parsed.u), nonce));
    const password = decoder.decode(maskBytes(base64ToBytes(parsed.p), nonce));
    if (
      !username
      || !password
      || username.length > MAX_USERNAME_LEN
      || password.length > MAX_PASSWORD_LEN
    ) {
      globalThis.localStorage?.removeItem(REMEMBER_STORAGE_KEY);
      return null;
    }
    return { username, password };
  } catch {
    try { globalThis.localStorage?.removeItem(REMEMBER_STORAGE_KEY); } catch { /* ignore */ }
    return null;
  }
}

export function saveRememberedCredentials(username: string, password: string): void {
  if (!username || !password) return;
  if (username.length > MAX_USERNAME_LEN || password.length > MAX_PASSWORD_LEN) return;
  try {
    const encoder = new TextEncoder();
    const nonce = randomNonce(16);
    const payload: StoredRememberPayload = {
      v: 1,
      n: bytesToBase64(nonce),
      u: bytesToBase64(maskBytes(encoder.encode(username), nonce)),
      p: bytesToBase64(maskBytes(encoder.encode(password), nonce)),
    };
    globalThis.localStorage?.setItem(REMEMBER_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
}

export function clearRememberedCredentials(): void {
  try {
    globalThis.localStorage?.removeItem(REMEMBER_STORAGE_KEY);
  } catch {
    // Ignore sandbox restrictions
  }
}

export function clearRememberedCredentialsForUser(username: string | null | undefined): void {
  const target = username?.trim().toLowerCase();
  if (!target) return;
  const saved = loadRememberedCredentials();
  if (saved && saved.username.trim().toLowerCase() === target) {
    clearRememberedCredentials();
  }
}
