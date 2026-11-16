import { afterEach,describe,it,expect,vi } from 'vitest';
import { imageAdmissionLimits,assertImageAdmission,assertImagePayloadBound } from '../src/services/imageAdmission';
const limits={global:3,perUser:2,maxPayloadBytes:10};
afterEach(()=>vi.unstubAllEnvs());
describe('transactional image admission',()=>{
 it('defaults off until coordinated rollout and rejects invalid enabled settings',()=>{
  vi.stubEnv('IMAGE_ADMISSION_LIMITS','');expect(imageAdmissionLimits()).toBeNull();
  vi.stubEnv('IMAGE_ADMISSION_LIMITS','true');vi.stubEnv('IMAGE_MAX_INFLIGHT','-1');expect(imageAdmissionLimits).toThrow();
 });
 it('checks bytes rather than character count before persistence',()=>{
  expect(()=>assertImagePayloadBound('abcd',limits)).not.toThrow();
  expect(()=>assertImagePayloadBound('中文中文',limits)).toThrow();
 });
 it('uses bounded projected DB reads and includes held tasks',async()=>{
  const findMany=vi.fn().mockResolvedValue([]);await assertImageAdmission({generatedImage:{findMany}} as any,'user',limits);
  expect(findMany).toHaveBeenCalledWith({where:{status:{in:['pending','running','needs_review']}},select:{id:true},take:3});
  expect(findMany).toHaveBeenCalledWith({where:{status:{in:['pending','running','needs_review']},userId:'user'},select:{id:true},take:2});
 });
 it('rejects global capacity without reserving a daily slot',async()=>{
  const findMany=vi.fn().mockResolvedValueOnce([{id:'a'},{id:'b'},{id:'c'}]).mockResolvedValueOnce([]);
  await expect(assertImageAdmission({generatedImage:{findMany}} as any,'user',limits)).rejects.toMatchObject({statusCode:503});
 });
 it('rejects per-user capacity while other accounts can still submit',async()=>{
  const findMany=vi.fn().mockResolvedValueOnce([{id:'a'},{id:'b'}]).mockResolvedValueOnce([{id:'a'},{id:'b'}]);
  await expect(assertImageAdmission({generatedImage:{findMany}} as any,'user',limits)).rejects.toMatchObject({statusCode:429});
 });
});
