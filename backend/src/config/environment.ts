import { isIP } from 'node:net';
import { applicationProfile } from './applicationEdition';

const DEFAULT_JWT_SECRETS = new Set([
  'secret',
  'your_super_secret_jwt_key_change_this_in_production',
]);

const DEFAULT_ADMIN_PASSWORDS = new Set(['admin123456']);
const DEFAULT_ENCRYPTION_SECRETS = new Set([
  'generate_a_random_secret_with_at_least_32_characters',
]);

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value || '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parsePort(value: string | undefined, fallback: number): number {
  if (!value?.trim() || !/^\d+$/.test(value.trim())) return fallback;
  const parsed = Number(value.trim());
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65_535 ? parsed : fallback;
}

export const environment = {
  isProduction: process.env.NODE_ENV === 'production',
  host: process.env.BACKEND_HOST?.trim() || '127.0.0.1',
  port: parsePort(process.env.PORT, 3001),
  corsOrigins: (process.env.CORS_ORIGINS || '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean),
  loginRateLimit: parsePositiveInteger(process.env.LOGIN_RATE_LIMIT, 5),
  // 默认 20 次/小时，匹配前端最大并发 8 + 留余量，避免第二批被拒
  generateRateLimit: parsePositiveInteger(process.env.GENERATE_RATE_LIMIT, 20),
  maxImageBytes: parsePositiveInteger(process.env.MAX_IMAGE_BYTES, 20 * 1024 * 1024),
  maxVideoBytes: parsePositiveInteger(process.env.MAX_VIDEO_BYTES, 512 * 1024 * 1024),
};

export function getJwtSecret(): string {
  const configured = process.env.JWT_SECRET?.trim();
  if (configured) {
    if (process.env.NODE_ENV === 'production' && (DEFAULT_JWT_SECRETS.has(configured) || configured.length < 32)) {
      throw new Error('JWT_SECRET must be a non-default value of at least 32 characters in production');
    }
    return configured;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET is required in production');
  }
  return 'secret';
}

export function isDefaultAdminPasswordConfigured(): boolean {
  return DEFAULT_ADMIN_PASSWORDS.has(process.env.ADMIN_PASSWORD || 'admin123456');
}

export function getApiConfigEncryptionSecret(): string {
  const configured = process.env.API_CONFIG_ENCRYPTION_KEY;
  if (configured) return configured;
  throw new Error('API_CONFIG_ENCRYPTION_KEY is required');
}

export function getTrustProxySetting(): boolean | number | string {
  const value = process.env.TRUST_PROXY?.trim();
  if (!value) return 'loopback';
  if (value.toLowerCase() === 'false') return false;
  if (value.toLowerCase() === 'true') return 1;

  const invalid = () => new Error('TRUST_PROXY must be false, true, a non-negative safe integer, or a comma-separated list of proxy aliases and IP/CIDR addresses');
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    if (!Number.isSafeInteger(hops)) throw invalid();
    return hops;
  }

  const aliases = new Set(['loopback', 'linklocal', 'uniquelocal']);
  const rules = value.split(',').map(rule => rule.trim());
  for (const rule of rules) {
    if (aliases.has(rule)) continue;
    const [address, prefix, ...extra] = rule.split('/');
    const family = isIP(address);
    // net.isIP rejects hexadecimal, octal and abbreviated IPv4 forms that
    // the downstream proxy parser otherwise accepts with surprising meaning.
    if (!family || address.includes('%') || extra.length > 0) throw invalid();
    if (prefix !== undefined && (!/^\d+$/.test(prefix) || Number(prefix) > (family === 4 ? 32 : 128))) {
      throw invalid();
    }
  }
  return rules.join(',');
}

export interface EnvironmentValidationResult {
  warnings: string[];
}

export function validateEnvironment(): EnvironmentValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const jwtSecret = getJwtSecret();
  const adminPassword = process.env.ADMIN_PASSWORD || 'admin123456';
  const encryptionSecret = process.env.API_CONFIG_ENCRYPTION_KEY;

  try { applicationProfile(); }
  catch (error) { errors.push(error instanceof Error ? error.message : 'Invalid application edition'); }

  if (process.env.PORT?.trim() && parsePort(process.env.PORT, 0) === 0) {
    errors.push('PORT must be an integer between 1 and 65535');
  }
  const frontendPortError = validateFrontendPort();
  if (frontendPortError) errors.push(frontendPortError);
  const publicAppUrlError = validatePublicAppUrl();
  if (publicAppUrlError) errors.push(publicAppUrlError);
  for (const origin of environment.corsOrigins) {
    try {
      const parsed = new URL(origin);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin || origin.includes('*')) {
        errors.push(`CORS origin must be an exact HTTP(S) origin without a path: ${origin}`);
      }
    } catch {
      errors.push(`CORS origin is invalid: ${origin}`);
    }
  }

  if (environment.isProduction) {
    if (DEFAULT_JWT_SECRETS.has(jwtSecret) || jwtSecret.length < 32) {
      errors.push('JWT_SECRET must be a non-default value of at least 32 characters');
    }
    if (
      DEFAULT_ADMIN_PASSWORDS.has(adminPassword)
      || adminPassword.length < 12
      || Buffer.byteLength(adminPassword, 'utf8') > 72
    ) {
      errors.push('ADMIN_PASSWORD must be non-default, at least 12 characters, and at most 72 UTF-8 bytes');
    }
    if (
      !encryptionSecret
      || encryptionSecret.length < 32
      || DEFAULT_ENCRYPTION_SECRETS.has(encryptionSecret)
    ) {
      errors.push('API_CONFIG_ENCRYPTION_KEY must be a non-default value of at least 32 characters');
    }
  } else {
    if (DEFAULT_JWT_SECRETS.has(jwtSecret)) {
      warnings.push('JWT_SECRET is using a development default');
    }
    if (DEFAULT_ADMIN_PASSWORDS.has(adminPassword)) {
      warnings.push('ADMIN_PASSWORD is using a development default');
    }
    if (
      !encryptionSecret
      || encryptionSecret.length < 32
      || DEFAULT_ENCRYPTION_SECRETS.has(encryptionSecret)
    ) {
      errors.push('API_CONFIG_ENCRYPTION_KEY must be a non-default value of at least 32 characters');
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid environment:\n- ${errors.join('\n- ')}`);
  }

  return { warnings };
}
import { validateFrontendPort, validatePublicAppUrl } from '../services/networkEntryPoints';
