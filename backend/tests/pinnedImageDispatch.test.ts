import { describe,it,expect,vi } from 'vitest';
import { ChannelSnapshotVault, type EncryptedChannelSnapshot } from '../src/services/channelSnapshot';
import { pinImageChannel, dispatchPinnedImage } from '../src/services/pinnedImageDispatch';
import type { DispatchRecord } from '../src/services/paidDispatch';
function setup(){
 const snapshots=new Map<string,EncryptedChannelSnapshot & {revoked:boolean}>();
 const vault=new ChannelSnapshotVault(new Map([['fixture',Buffer.alloc(32,8)]]),'fixture',{
  async insertIfAbsent(row){snapshots.set(row.revision,snapshots.get(row.revision)||{...row,revoked:false});return snapshots.get(row.revision)!},
  async read(revision){return snapshots.get(revision)||null},
 });
 let row:DispatchRecord|null=null;
 const store={async insertIfAbsent(v:DispatchRecord){row??={...v};return {...row}},async read(){return row?{...row}:null},
  async compareAndSet(before:DispatchRecord,after:DispatchRecord){if(!row||row.version!==before.version||row.state!==before.state)return false;row={...after};return true}};
 return {vault,snapshots,store};
}
const channel={provider:'fixture',model:'image',protocol:'openai-images',baseUrl:'https://old.invalid/v1',apiKey:'fixture-old-key',proxyUrl:null};
describe('offline submission to pinned worker dispatch coordinator',()=>{
 it('editing live config cannot switch a prepared task endpoint or key',async()=>{
  const {vault,store}=setup();const mutable={...channel};
  const task=await pinImageChannel('task','a'.repeat(64),mutable,vault);
  mutable.baseUrl='https://new.invalid/v1';mutable.apiKey='fixture-new-key';
  await vault.capture(mutable);
  const adapter=vi.fn(async()=>({url:'fixture-image'}));
  const result=await dispatchPinnedImage({task,vault,dispatchStore:store,adapter,classifyFailure:()=>({kind:'unknown'})});
  expect(result).toEqual({url:'fixture-image'});expect(adapter).toHaveBeenCalledWith(channel,expect.any(String));
 });
 it('unknown result stays held across worker coordinator recreation',async()=>{
  const {vault,store}=setup();const task=await pinImageChannel('task','a'.repeat(64),channel,vault);
  const adapter=vi.fn(async()=>{throw Error('socket lost after sending')});
  const run=()=>dispatchPinnedImage({task,vault,dispatchStore:store,adapter,classifyFailure:()=>({kind:'unknown'})});
  await expect(run()).rejects.toThrow('socket lost');await expect(run()).rejects.toThrow('outcome_unknown');expect(adapter).toHaveBeenCalledTimes(1);
 });
 it('revoked pinned channel never resolves to a replacement or makes an HTTP call',async()=>{
  const {vault,store,snapshots}=setup();const task=await pinImageChannel('task','a'.repeat(64),channel,vault);
  snapshots.get(task.channelRevision)!.revoked=true;await vault.capture({...channel,apiKey:'replacement'});
  const adapter=vi.fn();await expect(dispatchPinnedImage({task,vault,dispatchStore:store,adapter,classifyFailure:()=>({kind:'unknown'})})).rejects.toThrow('revoked');
  expect(adapter).not.toHaveBeenCalled();expect(await store.read()).toBeNull();
 });
});
