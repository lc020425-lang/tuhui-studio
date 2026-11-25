const REMEMBER_STORAGE_KEY = 'ai-draw-remembered-login';
const MAX_USERNAME_LEN = 64;

interface StoredRememberPayloadV2 {
  v: 2;
  u: string;
}

interface LegacyStoredRememberPayloadV1 {
  v: 1;
  n: string;
  u: string;
  p: string;
}

export interface RememberedCredentials {
  username: string;
  password: string;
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

/**
 * Loads only the remembered username (never stores or returns passwords from localStorage).
 * Any legacy v1 payload containing an obfuscated password is scrubbed immediately on load.
 */
export function loadRememberedCredentials(): RememberedCredentials | null {
  try {
    const raw = globalThis.localStorage?.getItem(REMEMBER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredRememberPayloadV2 | LegacyStoredRememberPayloadV1> | null;
    if (!parsed) {
      globalThis.localStorage?.removeItem(REMEMBER_STORAGE_KEY);
      return null;
    }
    if (parsed.v === 2 && typeof parsed.u === 'string') {
      const username = parsed.u.trim();
      if (!username || username.length > MAX_USERNAME_LEN) {
        globalThis.localStorage?.removeItem(REMEMBER_STORAGE_KEY);
        return null;
      }
      return { username, password: '' };
    }
    // Migrate and scrub legacy v1 payload so passwords are removed from localStorage immediately.
    if (parsed.v === 1 && typeof parsed.n === 'string' && typeof parsed.u === 'string') {
      const nonce = base64ToBytes(parsed.n);
      if (nonce.length >= 8 && nonce.length <= 64) {
        const username = new TextDecoder().decode(maskBytes(base64ToBytes(parsed.u), nonce)).trim();
        if (username && username.length <= MAX_USERNAME_LEN) {
          saveRememberedCredentials(username);
          return { username, password: '' };
        }
      }
    }
    globalThis.localStorage?.removeItem(REMEMBER_STORAGE_KEY);
    return null;
  } catch {
    try { globalThis.localStorage?.removeItem(REMEMBER_STORAGE_KEY); } catch { /* ignore */ }
    return null;
  }
}

export function saveRememberedCredentials(username: string, _password?: string): void {
  const trimmed = username.trim();
  if (!trimmed || trimmed.length > MAX_USERNAME_LEN) return;
  try {
    // Store username only; passwords must be managed by the browser password manager via autocomplete.
    const payload: StoredRememberPayloadV2 = {
      v: 2,
      u: trimmed,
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
