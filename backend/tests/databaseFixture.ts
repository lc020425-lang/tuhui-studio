import { createHash } from 'node:crypto';
import { BigIntStats, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

const backend = path.resolve(__dirname, '..');
interface TestContext { fixture: string; env: NodeJS.ProcessEnv }
const requireLocal = createRequire(import.meta.url);
const createTestContext: (root: string) => TestContext = requireLocal('../../scripts/testing/process-environment.cjs').createTestContext;
interface Allocation {
  root: string;
  rootIdentity: BigIntStats;
  schemaHash: string;
  env: NodeJS.ProcessEnv;
  databaseIdentity?: BigIntStats;
}
const registered = new WeakMap<DatabaseFixture, Allocation>();
const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const sameFile = (left: BigIntStats, right: BigIntStats) => left.dev === right.dev && left.ino === right.ino;
export interface DatabaseFixture extends TestContext { uploads: string; databaseUrl: string }

/** Fresh SQLite plus checked repository migrations, using the shared offline environment.
 * An optional excluded migration supports a populated pre-upgrade fixture. No resets or cleanup.
 * Call from vi.hoisted before importing any module that constructs a Prisma client.
 */
export function allocateDatabaseFixture(options: { excludeMigrations?: readonly string[] } = {}): DatabaseFixture {
  const context = createTestContext(path.resolve(backend, '..'));
  const root = realpathSync(context.fixture);
  if (path.dirname(root) !== realpathSync(os.tmpdir()) || lstatSync(root).isSymbolicLink()) throw new Error('Unsafe fixture root');

  const uploads = path.join(root, 'uploads');
  mkdirSync(uploads);
  const databaseUrl = `file:${path.join(root, 'fixture.db').replace(/\\/g, '/')}`;
  context.env.DATABASE_URL = databaseUrl;
  writeFileSync(path.join(root, 'schema.prisma'), readFileSync(path.join(backend, 'prisma/schema.prisma')));
  mkdirSync(path.join(root, 'migrations'));
  for (const entry of readdirSync(path.join(backend, 'prisma/migrations'))) {
    if (options.excludeMigrations?.includes(entry)) continue;
    cpSync(path.join(backend, 'prisma/migrations', entry), path.join(root, 'migrations', entry), { recursive: true, errorOnExist: true, force: false });
  }
  const fixture = { ...context, env: Object.freeze({ ...context.env }), uploads, databaseUrl };
  registered.set(fixture, {
    root, rootIdentity: lstatSync(root, { bigint: true }),
    schemaHash: hash(readFileSync(path.join(root, 'schema.prisma'))), env: { ...context.env },
  });
  migrateDatabaseFixture(fixture);
  Object.assign(process.env, context.env);
  return fixture;
}

export function migrateDatabaseFixture(fixture: DatabaseFixture, addMigrations: readonly string[] = []) {
  const allocation = registered.get(fixture);
  if (!allocation) throw new Error('Unregistered fixture');
  const root = realpathSync(fixture.fixture);
  const rootStat = lstatSync(fixture.fixture, { bigint: true });
  if (root !== allocation.root || root !== fixture.fixture || rootStat.isSymbolicLink() || !sameFile(rootStat, allocation.rootIdentity)) throw new Error('Unregistered fixture root');
  const expectedUrl = `file:${path.join(root, 'fixture.db').replace(/\\/g, '/')}`;
  if (fixture.databaseUrl !== expectedUrl || fixture.env.DATABASE_URL !== expectedUrl) throw new Error('Unsafe database target');
  for (const name of ['schema.prisma', 'migrations', 'fixture.db']) {
    const entry = path.join(root, name);
    if (existsSync(entry) && (lstatSync(entry).isSymbolicLink() || realpathSync(entry) !== entry)) throw new Error('Linked fixture data');
  }
  if (hash(readFileSync(path.join(root, 'schema.prisma'))) !== allocation.schemaHash) throw new Error('Changed fixture schema');
  const databasePath = path.join(root, 'fixture.db');
  if (allocation.databaseIdentity && (!existsSync(databasePath) || !sameFile(lstatSync(databasePath, { bigint: true }), allocation.databaseIdentity))) throw new Error('Replaced fixture database');
  for (const name of addMigrations) {
    if (!/^\d{14}_[a-z0-9_]+$/.test(name)) throw new Error('Invalid migration name');
    const source = path.join(backend, 'prisma/migrations', name);
    if (!existsSync(source)) throw new Error(`Repository migration is missing: ${name}`);
    cpSync(source, path.join(root, 'migrations', name), { recursive: true, errorOnExist: true, force: false });
  }
  const result = spawnSync(process.execPath, [path.join(backend, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', path.join(root, 'schema.prisma')], {
    cwd: root, env: allocation.env, encoding: 'utf8', timeout: 60_000,
  });
  if (result.status !== 0 || result.error) throw new Error(`Disposable migration failed: ${result.error?.message || result.stdout + result.stderr}`);
  allocation.databaseIdentity = lstatSync(databasePath, { bigint: true });
}
