import { describe, it, expect, vi } from 'vitest';
const mock=vi.hoisted(()=>({rows:[] as Array<{key:string;value:string}>,upsert:vi.fn()}));
vi.mock('../src/utils/prisma',()=>({prisma:{siteConfig:{findMany:async()=>mock.rows},$transaction:async(f:any)=>f({siteConfig:{findMany:async()=>mock.rows,upsert:mock.upsert}})}}));
vi.mock('../src/services/aiProviders',()=>({supportedProviderNames:[],isSupportedProvider:()=>false}));
import { siteConfigRevision } from '../src/services/siteConfigRevision';
import { adminRouter } from '../src/routes/admin';
describe('site configuration optimistic revision',()=>{
 it('is deterministic and changes when relevant values change',()=>{
  const allowed=new Set(['a','b']); const rows=[{key:'a',value:'1'},{key:'b',value:'2'}];
  expect(siteConfigRevision(rows,allowed)).toBe(siteConfigRevision([...rows].reverse(),allowed));
  expect(siteConfigRevision([...rows,{key:'unrelated',value:'x'}],allowed)).toBe(siteConfigRevision(rows,allowed));
  expect(siteConfigRevision([{key:'a',value:'different'}],allowed)).not.toBe(siteConfigRevision(rows,allowed));
 });
 it('rejects a stale form in the actual handler before writing any settings',async()=>{
  mock.rows=[{key:'site_name',value:'newer name'}];mock.upsert.mockClear();
  const route=adminRouter.stack.find(x=>x.route?.path==='/site-config'&&x.route.methods.put)!.route;
  const handler=route.stack.at(-1)!.handle;
  const error:any=await new Promise(resolve=>handler({body:{_revision:'0'.repeat(64),site_name:'stale name'}},{json:()=>resolve(null)},resolve));
  expect(error.statusCode).toBe(409);expect(mock.upsert).not.toHaveBeenCalled();
 });
 it('accepts current version in a serializable transaction',async()=>{
  mock.rows=[{key:'site_name',value:'existing'}];mock.upsert.mockClear();
  const revision=siteConfigRevision(mock.rows,new Set(['site_name']));
  const route=adminRouter.stack.find(x=>x.route?.path==='/site-config'&&x.route.methods.put)!.route;
  await new Promise<void>((resolve,reject)=>route.stack.at(-1)!.handle({body:{_revision:revision,site_name:'new'}},{json:()=>resolve()},reject));
  expect(mock.upsert).toHaveBeenCalledExactlyOnceWith({where:{key:'site_name'},update:{value:'new'},create:{key:'site_name',value:'new'}});
 });
});
