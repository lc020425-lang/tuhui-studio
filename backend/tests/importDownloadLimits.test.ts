import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
const calls=vi.hoisted(()=>({get:vi.fn(),lookup:vi.fn()}));
vi.mock('node:http',()=>({default:{get:calls.get}}));
vi.mock('node:https',()=>({default:{get:calls.get}}));
vi.mock('node:dns',()=>({promises:{lookup:calls.lookup}}));
import { downloadImportJson } from '../src/services/safeImportDownload';
afterEach(()=>vi.clearAllMocks());
function reply(statusCode:number,headers:Record<string,string>,chunks:Buffer[]) {
  calls.get.mockImplementationOnce((_url,options,callback)=>{
    expect(options.agent).toBe(false);
    const req=new EventEmitter();
    queueMicrotask(()=>{
      const res=Object.assign(new PassThrough(),{statusCode,headers});
      callback(res);
      for(const chunk of chunks){if(res.destroyed)break;res.write(chunk)}
      if(!res.destroyed)res.end();
    });return req;
  });
}
describe('import downloads are bounded before parsing',()=>{
  it('aborts streamed body over cap without relying on Content-Length',async()=>{
    reply(200,{},[Buffer.alloc(2_000_000),Buffer.alloc(2_000_001)]);
    await expect(downloadImportJson('https://8.8.8.8/x')).rejects.toThrow();
  });
  it('rejects declared oversized bodies',async()=>{
    reply(200,{'content-length':'4000001'},[]);
    await expect(downloadImportJson('https://8.8.8.8/x')).rejects.toThrow();
  });
  it('blocks redirected loopback without making another socket',async()=>{
    reply(302,{location:'http://127.0.0.1/internal'},[]);
    await expect(downloadImportJson('https://8.8.8.8/x')).rejects.toThrow();
    expect(calls.get).toHaveBeenCalledTimes(1);
  });
  it('blocks DNS resolution with any private address',async()=>{
    calls.lookup.mockResolvedValue([{address:'8.8.8.8',family:4},{address:'127.0.0.1',family:4}]);
    await expect(downloadImportJson('https://example.test/x')).rejects.toThrow();
    expect(calls.get).not.toHaveBeenCalled();
  });
  it('accepts a small uncompressed JSON response',async()=>{
    reply(200,{},[Buffer.from('{"skills":[]}')]);
    await expect(downloadImportJson('https://8.8.8.8/x')).resolves.toBe('{"skills":[]}');
  });
});
