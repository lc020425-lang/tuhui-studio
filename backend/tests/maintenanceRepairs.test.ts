import { describe, it, expect, vi, afterEach } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { publicImportAddress, importUrl } from '../src/services/safeImportDownload';
import { assertPersistentMediaRoot } from '../src/services/persistentMediaRoot';
afterEach(() => vi.unstubAllEnvs());
describe('external import boundary', () => {
  it.each(['127.0.0.1','10.1.2.3','192.168.1.1','172.16.1.1','169.254.169.254','100.64.0.1','0.0.0.0','224.1.1.1','::1','::ffff:127.0.0.1','fc00::1','fe80::1','2001:db8::1','2002:7f00:1::'])('rejects reserved address %s', address => expect(publicImportAddress(address)).toBe(false));
  it.each(['8.8.8.8','1.1.1.1','2606:4700:4700::1111'])('permits public address %s', address => expect(publicImportAddress(address)).toBe(true));
  it.each(['http://127.1/x','http://2130706433/x','http://[::1]/x','http://localhost/x','file:///etc/passwd','https://user:pass@example.com/x','https://example.com:8080/x'])('rejects unsafe URL %s', url => expect(() => importUrl(url)).toThrow());
  it('validates redirect targets by the same policy', () => expect(() => importUrl(new URL('//127.0.0.1', 'https://example.com/').href)).toThrow());
});
describe('persistent shared media root', () => {
  it('rejects outside paths and parent symlinks; permits new paths within root', async () => {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'media-root-test-'));
    try {
      const root = path.join(temp,'persistent'); await fs.mkdir(root);
      vi.stubEnv('NODE_ENV','production'); vi.stubEnv('MEDIA_PERSISTENT_ROOT',root);
      await expect(assertPersistentMediaRoot(path.join(root,'images','new'))).resolves.toBeUndefined();
      await expect(assertPersistentMediaRoot(path.join(temp,'ephemeral'))).rejects.toThrow();
      await expect(assertPersistentMediaRoot(root)).rejects.toThrow();
      // Directory junctions exercise the same escape checks without Windows symlink privileges.
      const linkType = process.platform === 'win32' ? 'junction' : 'dir';
      await fs.symlink(temp,path.join(root,'escape'),linkType);
      await expect(assertPersistentMediaRoot(path.join(root,'escape','images'))).rejects.toThrow();
      await fs.symlink(path.join(temp,'missing'),path.join(root,'dangling'),linkType);
      await expect(assertPersistentMediaRoot(path.join(root,'dangling','images'))).rejects.toThrow();
    } finally { await fs.rm(temp,{recursive:true,force:true}); }
  });
});
