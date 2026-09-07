import { describe, expect, it } from 'vitest';
import { sqliteDatasourceUrl } from '../src/utils/sqliteConnection';

describe('SQLite connection policy', () => {
  it('uses one connection for a SQLite writer instead of competing connections in the same engine', () => {
    expect(sqliteDatasourceUrl('file:/tmp/fixture.db')).toBe('file:/tmp/fixture.db?connection_limit=1');
    expect(sqliteDatasourceUrl('file:D:/test fixtures/unit.db')).toBe('file:D:/test fixtures/unit.db?connection_limit=1');
    expect(sqliteDatasourceUrl('file:relative.db')).toBe('file:relative.db?connection_limit=1');
  });
  it('retains other SQLite options and replaces duplicate connection limits without rewriting the path', () => {
    expect(sqliteDatasourceUrl('file:/tmp/a%20b.db?socket_timeout=5&connection_limit=9&connection_limit=2'))
      .toBe('file:/tmp/a%20b.db?socket_timeout=5&connection_limit=1');
  });
  it('is idempotent and leaves schema-default or non-SQLite configuration unchanged', () => {
    const url = 'file:/tmp/fixture.db?connection_limit=1';
    expect(sqliteDatasourceUrl(url)).toBe(url);
    expect(sqliteDatasourceUrl(undefined)).toBeUndefined();
    expect(sqliteDatasourceUrl('postgresql://fixture.invalid/test')).toBe('postgresql://fixture.invalid/test');
  });
});
