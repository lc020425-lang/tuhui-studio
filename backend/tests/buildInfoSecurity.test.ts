import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ read: vi.fn(), entries: vi.fn() }));
vi.mock('fs', () => ({ readFileSync: mocks.read, readdirSync: mocks.entries }));
import { getBuildInfo, migrationFingerprint, validateBuildInfo } from '../src/services/buildInfo';

beforeEach(() => { vi.resetAllMocks(); });

describe('构建迁移清单的本地文件来源', () => {
  it('只读取固定部署目录readdir给出的真实目录项，不接受请求提交的路径', () => {
    mocks.entries.mockReturnValue([
      { name: '20261027_init', isDirectory: () => true },
      { name: 'linked-directory', isDirectory: () => false },
      { name: 'migration_lock.toml', isDirectory: () => false },
    ]);
    mocks.read.mockImplementation((filename: string) => {
      if (filename.endsWith(`${path.sep}release.json`)) throw new Error('测试源代码构建');
      if (filename.endsWith(`${path.sep}VERSION`)) return '1.1.0';
      if (filename.endsWith(path.join('20261027_init', 'migration.sql'))) return Buffer.from('SELECT 1;');
      throw new Error('非预期本地文件读取');
    });
    const build = getBuildInfo();
    expect(build).toMatchObject({ version: '1.1.0', buildType: 'source', migrations: [{ name: '20261027_init', sha256: expect.stringMatching(/^[a-f0-9]{64}$/) }] });
    expect(build.schemaFingerprint).toBe(migrationFingerprint(build.migrations));
    expect(mocks.entries).toHaveBeenCalledWith(expect.stringContaining(path.join('backend', 'prisma', 'migrations')), { withFileTypes: true });
    expect(mocks.read.mock.calls.filter(([filename]) => String(filename).endsWith('migration.sql'))).toHaveLength(1);
  });

  it.each(['../escape', 'nested/escape', 'nested\\escape', '/absolute', 'C:\\absolute', 'encoded%2fescape'])(
    '打包迁移标识符拒绝路径内容：%s', name => {
      const migrations = [{ name, sha256: 'a'.repeat(64) }];
      expect(() => validateBuildInfo({
        format: 1, version: '1.1.0', revision: 'unknown', builtAt: null,
        schemaFingerprint: migrationFingerprint(migrations), dataEpoch: 'postgres-v1', buildType: 'source', migrations,
      })).toThrow('Invalid migration inventory');
    },
  );
});
