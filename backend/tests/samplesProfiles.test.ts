import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const fixture=await vi.hoisted(async()=> (await import('./databaseFixture')).allocateDatabaseFixture());
import {sampleFixture} from './samplesFixture';
import {createImageTaskProfiles} from '../src/samples/profiles';
let c:Awaited<ReturnType<typeof sampleFixture>>,profiles:ReturnType<typeof createImageTaskProfiles>;
const contract={sizes:['1024x1024','1536x864'],qualities:['medium','high'],maxReferences:2};
beforeEach(async()=>{c=await sampleFixture(fixture);profiles=createImageTaskProfiles(c.db);});afterEach(()=>c.db.$disconnect());
describe('explicit image task model contracts',()=>{
 it('does not infer a task contract or any callable model from enabled model names alone',async()=>{expect(await profiles.catalog()).toEqual([]);const view=await profiles.get(c.admin);expect(view.providers.find(p=>p.provider===c.provider)?.models[0].contract).toBeNull();expect(JSON.stringify(view)).not.toContain('fixture-call-key');});
 it('saves declared actual sizes and checks provider, exact model and current admin revision',async()=>{
  const current=await profiles.get(c.admin);await expect(profiles.put(c.actor,{revision:current.revision,provider:c.provider,model:c.model,contract})).rejects.toMatchObject({statusCode:403});
  const saved=await profiles.put(c.admin,{revision:current.revision,provider:c.provider,model:c.model,contract});expect(saved.revision).not.toBe(current.revision);
  const list=await profiles.catalog();expect(list[0]).toMatchObject({selection:c.selection,maxReferences:2,qualities:['medium','high']});expect(list[0].sizes[1]).toMatchObject({value:'1536x864',width:1536,height:864});expect(list[0].sizes[1].label).toContain('16:9');
  await expect(profiles.put(c.admin,{revision:current.revision,provider:c.provider,model:c.model,contract})).rejects.toMatchObject({statusCode:409});
 });
 it('rejects unknown fields, out-of-range dimensions, arrays as enum values and unsupported protocols',async()=>{
  const v=await profiles.get(c.admin),body={revision:v.revision,provider:c.provider,model:c.model,contract};
  for(const invalid of [{...contract,sizes:['8192x8192']},{...contract,qualities:[['medium']]},{...contract,maxReferences:9},{...contract,autoEnable:true}])await expect(profiles.put(c.admin,{...body,contract:invalid})).rejects.toMatchObject({statusCode:400});
  await c.db.apiConfig.update({where:{provider:c.provider},data:{apiProtocol:'openai-chat'}});const next=await profiles.get(c.admin);await expect(profiles.put(c.admin,{...body,revision:next.revision})).rejects.toMatchObject({statusCode:400});
 });
 it('invalidates prepared work when credentials, capability or declared contract changes',async()=>{
  const view=await profiles.get(c.admin);await profiles.put(c.admin,{revision:view.revision,provider:c.provider,model:c.model,contract});const prepared=await profiles.prepare(c.selection,'1024x1024','medium',1);
  await expect(profiles.prepare(c.selection,'4096x4096','medium',1)).rejects.toMatchObject({statusCode:400});await expect(profiles.prepare(c.selection,'1024x1024','low',1)).rejects.toMatchObject({statusCode:400});await expect(profiles.prepare(c.selection,'1024x1024','medium',3)).rejects.toMatchObject({statusCode:400});
  await c.db.apiConfig.update({where:{provider:c.provider},data:{apiKey:'different-fixture-key'}});await expect(profiles.verify(prepared)).rejects.toMatchObject({statusCode:409});
  await c.db.apiConfig.update({where:{provider:c.provider},data:{isActive:false}});expect(await profiles.catalog()).toEqual([]);
 });
});
