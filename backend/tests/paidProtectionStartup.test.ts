import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { mkdtempSync,writeFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const m=vi.hoisted(()=>({query:vi.fn()}));
vi.mock('../src/utils/prisma',()=>({prisma:{$queryRaw:m.query}}));
import { assertPaidProtectionReady,paidImageProtectionEnabled } from '../src/services/paidImageRuntime';
let dir='';
const key=()=>{dir=mkdtempSync(join(tmpdir(),'paid-key-'));const file=join(dir,'key');writeFileSync(file,'a'.repeat(64));return file;};
beforeEach(()=>{vi.unstubAllEnvs();m.query.mockReset().mockResolvedValue([]);});
afterEach(()=>{vi.unstubAllEnvs();if(dir)rmSync(dir,{recursive:true,force:true});dir='';});
describe('paid protection startup gate',()=>{
 it('is disabled by default and does not touch the schema',async()=>{expect(paidImageProtectionEnabled()).toBe(false);await assertPaidProtectionReady();expect(m.query).not.toHaveBeenCalled();});
 it('refuses startup when the switch is on but no key is configured',async()=>{
  vi.stubEnv('PAID_IMAGE_PROTECTION','true');
  await expect(assertPaidProtectionReady()).rejects.toThrow(/key file required/i);
  expect(m.query).not.toHaveBeenCalled();
 });
 it('refuses startup on a malformed key',async()=>{
  vi.stubEnv('PAID_IMAGE_PROTECTION','true');vi.stubEnv('CHANNEL_SNAPSHOT_KEY_FILE',key().replace(/key$/,'missing'));
  await expect(assertPaidProtectionReady()).rejects.toThrow(/ENOENT|key/i);
 });
 it('refuses startup when the dispatch schema is missing',async()=>{
  vi.stubEnv('PAID_IMAGE_PROTECTION','true');vi.stubEnv('CHANNEL_SNAPSHOT_KEY_FILE',key());
  m.query.mockRejectedValueOnce(Object.assign(Error('relation does not exist'),{code:'42P01'}));
  await expect(assertPaidProtectionReady()).rejects.toThrow(/relation does not exist/);
 });
 it('starts only when key and schema both validate',async()=>{
  vi.stubEnv('PAID_IMAGE_PROTECTION','true');vi.stubEnv('CHANNEL_SNAPSHOT_KEY_FILE',key());
  await expect(assertPaidProtectionReady()).resolves.toBeUndefined();
  expect(m.query).toHaveBeenCalledTimes(1);
 });
});
