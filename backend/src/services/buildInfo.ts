import { createHash } from 'crypto';
import { readFileSync, readdirSync } from 'fs';
import path from 'path';

export interface MigrationIdentity { name: string; sha256: string }
export interface BuildInfo {
  format: 1; version: string; revision: string; builtAt: string | null;
  schemaFingerprint: string; dataEpoch: string; buildType: 'source' | 'release';
  migrations: MigrationIdentity[];
  capabilities?: string[];
}
export const PERSONAL_EDITION_CAPABILITY = 'personal-edition-v1';
export const STABLE_VERSION = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
export const SHA256 = /^[a-f0-9]{64}$/;
export function migrationFingerprint(migrations: MigrationIdentity[]): string {
  return createHash('sha256').update(JSON.stringify(migrations)).digest('hex');
}
export function validateBuildInfo(value: unknown, release = false): BuildInfo {
  const b = value as BuildInfo;
  if (!b || b.format !== 1 || !STABLE_VERSION.test(b.version) || b.dataEpoch !== 'postgres-v1'
    || !SHA256.test(b.schemaFingerprint) || !Array.isArray(b.migrations) || !b.migrations.length
    || !['release', 'source'].includes(b.buildType)
    || (release && b.buildType !== 'release')
    || (b.buildType === 'release' && (!/^[a-f0-9]{40}$/.test(b.revision)
      || typeof b.builtAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(b.builtAt)
      || !Number.isFinite(Date.parse(b.builtAt))))) {
    throw new Error('Invalid release build metadata');
  }
  if (b.capabilities !== undefined && (!Array.isArray(b.capabilities) || b.capabilities.length > 32
    || b.capabilities.some((item, index) => typeof item !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(item)
      || (index > 0 && b.capabilities![index - 1] >= item)))) {
    throw new Error('Invalid build capabilities');
  }
  let previous = '';
  for (const m of b.migrations) {
    if (!m || typeof m.name !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(m.name)
      || m.name <= previous || !SHA256.test(m.sha256)) throw new Error('Invalid migration inventory');
    previous = m.name;
  }
  if (migrationFingerprint(b.migrations) !== b.schemaFingerprint) throw new Error('Migration fingerprint mismatch');
  return { format: 1, version: b.version, revision: b.revision, builtAt: b.builtAt,
    schemaFingerprint: b.schemaFingerprint, dataEpoch: b.dataEpoch, buildType: b.buildType,
    migrations: b.migrations.map(m => ({ name: m.name, sha256: m.sha256 })),
    ...(b.capabilities !== undefined ? { capabilities: [...b.capabilities] } : {}) };
}

/** VERSION and packaged metadata describe this binary; runtime env cannot impersonate another release. */
export function getBuildInfo(): BuildInfo {
  const root = path.resolve(__dirname, '../../..');
  try {
    return validateBuildInfo(JSON.parse(readFileSync(path.join(root, 'release.json'), 'utf8')));
  } catch {
    let version = '0.0.0';
    let migrations: MigrationIdentity[] = [];
    try {
      const candidate = readFileSync(path.join(root, 'VERSION'), 'utf8').trim();
      if (STABLE_VERSION.test(candidate)) version = candidate;
      const migrationRoot = path.resolve(__dirname, '../../prisma/migrations');
      migrations = readdirSync(migrationRoot, { withFileTypes: true }).filter(x => x.isDirectory())
        .map(x => ({ name: x.name, sha256: createHash('sha256')
          .update(readFileSync(path.join(migrationRoot, x.name, 'migration.sql'))).digest('hex') }))
        .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    } catch { /* Unpackaged source remains explicitly unmanaged, never an installable release. */ }
    return { format: 1, version, revision: 'unknown', builtAt: null, migrations,
      schemaFingerprint: migrationFingerprint(migrations), dataEpoch: 'postgres-v1', buildType: 'source',
      capabilities: [PERSONAL_EDITION_CAPABILITY] };
  }
}
