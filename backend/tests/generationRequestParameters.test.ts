import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
const mocks=vi.hoisted(()=>({generate:vi.fn(),create:vi.fn(),updateMany:vi.fn(),findImage:vi.fn(),findConfig:vi.fn(),save:vi.fn(),release:vi.fn()}));
vi.mock('../src/utils/prisma',()=>{const tx={generatedImage:{create:mocks.create,updateMany:mocks.updateMany,findUnique:mocks.findImage},apiConfig:{findUnique:mocks.findConfig}};return {prisma:{...tx,$transaction:(fn:(value:typeof tx)=>unknown)=>fn(tx)}};});
vi.mock('../src/utils/databaseRetry',()=>({withSerializedDatabaseWrite:(_label:string,fn:()=>unknown)=>fn(),withDatabaseRetry:(_label:string,fn:()=>unknown)=>fn(),isTransientDatabaseError:()=>false}));
vi.mock('../src/utils/logger',()=>({logger:{info:vi.fn(),warn:vi.fn(),error:vi.fn()}}));
vi.mock('../src/utils/apiKeyCrypto',()=>({decryptApiKey:(value:string)=>value,decryptProxyUrl:()=>null}));
vi.mock('../src/services/aiProviders',()=>({
 normalizeProviderName:(value:string)=>value,isCustomProviderName:()=>true,isSupportedProvider:()=>false,normalizeCustomApiProtocol:(value:string)=>value,parseCustomModelCapabilities:()=>({}),resolveProviderApiKey:(_name:string,key:string)=>key,
 CustomOpenAICompatibleProvider:class{getModelCapabilities(){return {textToImage:true,imageToImage:true,strength:false};}generate(...args:unknown[]){return mocks.generate(...args);}}
}));
vi.mock('../src/services/imageStorage',()=>({getUploadDirectory:()=>'/isolated-fixture',storageDirectoryForRecord:(value:string)=>value,getImageStorage:()=>({save:mocks.save,remove:vi.fn()})}));
vi.mock('../src/services/usageStats',()=>({recordGenerationSuccess:vi.fn(),recordGenerationFailure:vi.fn()}));
vi.mock('../src/services/aiConcurrency',()=>({withAiConcurrencyLimit:(fn:()=>unknown)=>fn()}));
vi.mock('../src/services/maintenance',()=>({trackMaintenanceWork:(fn:()=>unknown)=>Promise.resolve().then(fn)}));
vi.mock('../src/services/generationQuota',()=>({reserveGenerationSlot:async()=>({allowPublic:false}),releaseGenerationSlot:mocks.release,localDayBounds:()=>({date:'2026-09-07'})}));
import {generateImage,waitForActiveGenerations,type GenerateImageRequest} from '../src/services/generation';
const request=(seed?:number):GenerateImageRequest=>({provider:'custom-fixture',model:'fixture-image',prompt:'Synthetic request contract test',negPrompt:'',style:'default',width:1024,height:1024,quality:'medium',...(seed===undefined?{}:{seed})});
beforeEach(()=>{vi.clearAllMocks();mocks.findConfig.mockResolvedValue({provider:'custom-fixture',isActive:true,models:'["fixture-image"]',capabilities:'{}',apiProtocol:'openai-images',apiKey:'isolated-placeholder',baseUrl:'https://fixture.invalid/v1'});mocks.create.mockResolvedValue({});mocks.updateMany.mockResolvedValue({count:1});mocks.findImage.mockResolvedValue({status:'running'});mocks.generate.mockResolvedValue({imageUrl:'data:image/png;base64,ZmFrZQ==',duration:1});mocks.save.mockResolvedValue({imageUrl:'/fixture.png',thumbnailUrl:'/fixture-thumb.png'});});
afterEach(()=>waitForActiveGenerations(1000));
describe('generation forwards only requested optional parameters',()=>{
 it('does not invent a random seed when the user did not provide one',async()=>{const result=await generateImage(request(),'127.0.0.1','fixture-user');expect(result.pending).toBe(true);expect(await waitForActiveGenerations(1000)).toBe(true);expect(mocks.generate).toHaveBeenCalledTimes(1);expect(mocks.generate.mock.calls[0][0].seed).toBeUndefined();});
 it.each([0,42,2147483647])('preserves explicitly requested seed %s without changing it',async seed=>{await generateImage(request(seed),'127.0.0.1','fixture-user');await waitForActiveGenerations(1000);expect(mocks.generate.mock.calls[0][0].seed).toBe(seed);});
 it.each([-1,1.5,2147483648])('rejects invalid seed %s before reserving or creating a task',async seed=>{await expect(generateImage(request(seed),'127.0.0.1','fixture-user')).rejects.toMatchObject({statusCode:400});expect(mocks.create).not.toHaveBeenCalled();expect(mocks.generate).not.toHaveBeenCalled();});
});


describe('measured output dimensions remain distinct from requested dimensions',()=>{
 it('stores verified file dimensions and retains the requested size in diagnostics',async()=>{
  mocks.save.mockResolvedValue({imageUrl:'/fixture.png',thumbnailUrl:'/fixture-thumb.png',width:1254,height:1254});
  const original=request();await generateImage(original,'127.0.0.1','fixture-user');await waitForActiveGenerations(1000);
  const completion=mocks.updateMany.mock.calls.map(call=>call[0]).find(arg=>arg.data.status==='completed');
  expect(completion.data).toMatchObject({width:1254,height:1254});
  expect(JSON.parse(completion.data.diagnostics).image_size).toEqual({version:1,requestedWidth:1024,requestedHeight:1024,actualWidth:1254,actualHeight:1254});
  expect(original.width).toBe(1024);expect(original.height).toBe(1024);
 });
});
