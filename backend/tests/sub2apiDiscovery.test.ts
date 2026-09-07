import {beforeEach,describe,expect,it,vi} from 'vitest';
const outgoing=vi.hoisted(()=>vi.fn());vi.mock('../src/services/aiProviders/proxyFetch',()=>({outboundFetch:outgoing}));
import {syncSub2ApiModels,normalizeSub2ApiBaseUrl} from '../src/services/sub2apiModelSync';
const key='fixture-management-key-not-real';
const groups=()=>new Response(JSON.stringify({code:0,data:[{id:7,name:'Fixture language',platform:'openai',status:'active'},{id:8,name:'Fixture image',platform:'openai',status:'active'}]}));
const models=(values=['fixture-text'])=>new Response(JSON.stringify({code:0,data:{models:values}}));
beforeEach(()=>outgoing.mockReset());
describe('Sub2API administrator catalog reads, never inference or user credentials',()=>{
 it('needs only Base URL plus admin key and preserves the installation prefix',async()=>{
  outgoing.mockResolvedValueOnce(groups()).mockResolvedValueOnce(models(['fixture-text','fixture-text'])).mockResolvedValueOnce(models(['fixture-image']));
  const result=await syncSub2ApiModels('http://127.0.0.1:9876/platform/v1',key);
  expect(result.models).toEqual(['fixture-image','fixture-text']);expect(result.catalog).toHaveLength(2);expect(result.activeGroupCount).toBe(2);
  expect(outgoing.mock.calls.map(c=>String(c[0]))).toEqual(['http://127.0.0.1:9876/platform/api/v1/admin/groups/all','http://127.0.0.1:9876/platform/api/v1/admin/groups/7/models-list-candidates','http://127.0.0.1:9876/platform/api/v1/admin/groups/8/models-list-candidates']);
  for(const [,options] of outgoing.mock.calls){expect(options.method).toBe('GET');expect(options.headers['x-api-key']).toBe(key);expect(options.headers.Authorization).toBeUndefined();expect(options.redirect).toBe('error');}
  expect(JSON.stringify(result)).not.toContain(key);expect(JSON.stringify(result)).not.toContain('apiKey');expect(result.catalog[0]).toMatchObject({availability:'unverified',source:'admin-group-candidates'});
 });
 it('returns stable origin-bound item identifiers without incorporating any credential',async()=>{
  outgoing.mockImplementation(()=>Promise.resolve(models()));outgoing.mockResolvedValueOnce(groups());const first=await syncSub2ApiModels('https://fixture.invalid',key);
  outgoing.mockResolvedValueOnce(groups());const second=await syncSub2ApiModels('https://fixture.invalid','another-fixture-admin-key');expect(second.catalog.map(i=>i.id)).toEqual(first.catalog.map(i=>i.id));
  outgoing.mockResolvedValueOnce(groups());const third=await syncSub2ApiModels('https://other-fixture.invalid',key);expect(third.catalog[0].id).not.toBe(first.catalog[0].id);
 });
 it.each(['http://external.invalid','https://user:pass@fixture.invalid','https://fixture.invalid/?secret=1','https://fixture.invalid/#secret','ftp://fixture.invalid','https://fixture.invalid/a/../b','https://fixture.invalid/%2fother','https://fixture.invalid/a/%2e%2e/b','https://fixture.invalid/a/%2E/b'])('rejects unsafe Base URL %s before sending credentials',async base=>{
  await expect(syncSub2ApiModels(base,key)).rejects.toThrow();expect(outgoing).not.toHaveBeenCalled();
 });
 it('normalizes common root and API suffixes without discarding legitimate prefixes',()=>{
  expect(normalizeSub2ApiBaseUrl('https://fixture.invalid/api/v1')).toBe('https://fixture.invalid');expect(normalizeSub2ApiBaseUrl('http://localhost:1234/install/v1/')).toBe('http://localhost:1234/install');
 });
 it.each([401,403,404,429,500,302])('does not expose reflected secrets from HTTP %s',async status=>{
  outgoing.mockResolvedValueOnce(new Response(JSON.stringify({message:'upstream reflected '+key}),{status}));
  await expect(syncSub2ApiModels('https://fixture.invalid',key)).rejects.not.toThrow(key);expect(outgoing).toHaveBeenCalledTimes(1);
 });
 it('does not publish partial catalogs when a later group fails',async()=>{
  outgoing.mockResolvedValueOnce(groups()).mockResolvedValueOnce(models()).mockResolvedValueOnce(new Response('fixture upstream denied',{status:503}));
  await expect(syncSub2ApiModels('https://fixture.invalid',key)).rejects.toThrow();
 });
 it('rejects a successful response containing the administrator credential without returning it as a model',async()=>{
  outgoing.mockResolvedValueOnce(groups()).mockResolvedValueOnce(models([key]));await expect(syncSub2ApiModels('https://fixture.invalid',key)).rejects.not.toThrow(key);
 });
 it('fails closed on malformed protocol payloads and does not scan alternate credential endpoints',async()=>{
  outgoing.mockResolvedValueOnce(new Response(JSON.stringify({data:{items:[]}})));await expect(syncSub2ApiModels('https://fixture.invalid',key)).rejects.toThrow();expect(outgoing).toHaveBeenCalledTimes(1);
 });
 it('keeps an authenticated empty directory distinct from a transport failure',async()=>{
  outgoing.mockResolvedValueOnce(new Response(JSON.stringify({code:0,data:[]})));const result=await syncSub2ApiModels('https://fixture.invalid',key);expect(result.models).toEqual([]);expect(result.activeGroupCount).toBe(0);
 });
 it('checks current permission before each request, not only once before a long sync',async()=>{
  outgoing.mockResolvedValueOnce(groups());const beforeRequest=vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('Revoked'));
  await expect(syncSub2ApiModels('https://fixture.invalid',key,{beforeRequest})).rejects.toThrow();expect(outgoing).toHaveBeenCalledTimes(1);expect(beforeRequest).toHaveBeenCalledTimes(2);
 });
 it('bounds successful JSON response bodies',async()=>{
  outgoing.mockResolvedValueOnce(new Response('x'.repeat(2*1024*1024+1)));await expect(syncSub2ApiModels('https://fixture.invalid',key)).rejects.toThrow();expect(outgoing).toHaveBeenCalledTimes(1);
 });
 it('rejects non-string models and excessive group inventories rather than silently truncating',async()=>{
  outgoing.mockResolvedValueOnce(groups()).mockResolvedValueOnce(new Response(JSON.stringify({code:0,data:{models:[['fixture-model']]}})));await expect(syncSub2ApiModels('https://fixture.invalid',key)).rejects.toThrow();
  outgoing.mockReset();outgoing.mockResolvedValueOnce(new Response(JSON.stringify({code:0,data:Array.from({length:65},(_,id)=>({id:id+1,name:'Fixture'}))})));await expect(syncSub2ApiModels('https://fixture.invalid',key)).rejects.toThrow();expect(outgoing).toHaveBeenCalledTimes(1);
 });
 it.each(['https://fixture.invalid','https://fixture.invalid/install/','https://fixture.invalid/install/v1','https://fixture.invalid/api/v1','http://127.0.0.1:19876/prefix/v1'])('canonical URL normalization is idempotent for %s',base=>{
  const once=normalizeSub2ApiBaseUrl(base);expect(normalizeSub2ApiBaseUrl(once)).toBe(once);
 });

});
