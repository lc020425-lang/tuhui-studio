import { describe,it,expect } from 'vitest';
import { ChannelSnapshotVault,type ChannelSnapshot,type EncryptedChannelSnapshot } from '../src/services/channelSnapshot';
const config:ChannelSnapshot={provider:'fixture',protocol:'openai-images',model:'image',baseUrl:'http://private-model:8080/v1',apiKey:'fixture-secret-not-production',proxyUrl:'http://user:fixture-password@proxy:8080'};
function setup(){
 const rows=new Map<string,EncryptedChannelSnapshot & {revoked:boolean}>();
 const store={async insertIfAbsent(row:EncryptedChannelSnapshot){if(!rows.has(row.revision))rows.set(row.revision,{...row,revoked:false});return rows.get(row.revision)!},async read(revision:string){return rows.get(revision)||null}};
 const keys=new Map([['key1',Buffer.alloc(32,7)],['key2',Buffer.alloc(32,9)]]);
 return {rows,store,keys,vault:new ChannelSnapshotVault(keys,'key1',store)};
}
describe('encrypted immutable channel pinning',()=>{
 it('old task resolves old endpoint/key after live configuration changes',async()=>{
  const {vault}=setup();const old=await vault.capture(config);const next=await vault.capture({...config,baseUrl:'https://new.example/v1',apiKey:'new-fixture'});
  expect(old).not.toBe(next);expect(await vault.resolve(old)).toEqual(config);expect((await vault.resolve(next)).apiKey).toBe('new-fixture');
 });
 it('stores no plaintext credentials; duplicate capture has stable identity',async()=>{
  const {vault,rows}=setup();const revisions=await Promise.all(Array.from({length:8},()=>vault.capture(config)));
  expect(new Set(revisions).size).toBe(1);expect(rows.size).toBe(1);
  const stored=JSON.stringify([...rows.values()]);for(const secret of [config.apiKey,config.proxyUrl!,config.baseUrl])expect(stored).not.toContain(secret);
 });
 it('explicit revocation denies old tasks rather than falling back to new channel',async()=>{
  const {vault,rows}=setup();const revision=await vault.capture(config);rows.get(revision)!.revoked=true;
  await expect(vault.resolve(revision)).rejects.toThrow('revoked');
 });
 it('key rotation retains readable historical pins with retained old keys',async()=>{
  const {vault,keys,store}=setup();const old=await vault.capture(config);
  const rotated=new ChannelSnapshotVault(keys,'key2',store);const current=await rotated.capture(config);
  expect(current).not.toBe(old);expect(await rotated.resolve(old)).toEqual(config);
  const retired=new ChannelSnapshotVault(new Map([['key2',keys.get('key2')!]]),'key2',store);
  await expect(retired.resolve(old)).rejects.toThrow('unavailable');
 });
 it('rejects tampering and cross-revision ciphertext swapping',async()=>{
  const {vault,rows}=setup();const a=await vault.capture(config),b=await vault.capture({...config,model:'other'});
  rows.get(a)!.ciphertext=rows.get(b)!.ciphertext;
  await expect(vault.resolve(a)).rejects.toThrow('authentication');
 });
 it.each([0,4,8,12,13,14,15,17])('rejects a %i-byte authentication tag',async length=>{
  const {vault,rows}=setup();const revision=await vault.capture(config);
  const row=rows.get(revision)!,parts=row.ciphertext.split('.');
  const tag=Buffer.from(parts[1],'base64url');expect(tag.length).toBe(16);
  parts[1]=Buffer.concat([tag,Buffer.alloc(1)]).subarray(0,length).toString('base64url');
  row.ciphertext=parts.join('.');
  await expect(vault.resolve(revision)).rejects.toThrow('authentication');
 });
 it('rejects a modified full-length authentication tag',async()=>{
  const {vault,rows}=setup();const revision=await vault.capture(config);
  const row=rows.get(revision)!,parts=row.ciphertext.split('.');
  const tag=Buffer.from(parts[1],'base64url');tag[0]^=1;parts[1]=tag.toString('base64url');
  row.ciphertext=parts.join('.');
  await expect(vault.resolve(revision)).rejects.toThrow('authentication');
 });
 it('does not echo keys in invalid input failures',async()=>{
  const {vault}=setup();await expect(vault.capture({...config,baseUrl:'file:///fixture-secret'})).rejects.toThrow('Invalid channel endpoint');
 });
});
