import { expect, it, vi } from 'vitest';
const fixture = await vi.hoisted(async () => (await import('./assetsFixture')).allocateAssetsFixture());
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { migrateDatabaseFixture } from './databaseFixture';

it('refuses a forged allocation object even when its paths match an allocated fixture', () => {
  expect(() => migrateDatabaseFixture({ ...fixture })).toThrow(/registered/i);
});
it('refuses a changed copied schema rather than letting a later caller redirect the datasource', () => {
  const schema = path.join(fixture.fixture, 'schema.prisma');
  const original = readFileSync(schema);
  try {
    writeFileSync(schema, Buffer.concat([original, Buffer.from('\n// Changed after registration\n')]));
    expect(() => migrateDatabaseFixture(fixture)).toThrow(/schema/i);
  } finally { writeFileSync(schema, original); }
});
