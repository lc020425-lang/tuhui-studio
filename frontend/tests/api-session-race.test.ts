import { afterEach, describe, expect, it } from 'vitest';
import { AxiosError, type AxiosAdapter } from 'axios';
import { api } from '../src/api';
import { useAdminStore, useUserStore } from '../src/store';

afterEach(()=>{useAdminStore.setState({token:null,username:null});useUserStore.setState({token:null,userId:null,username:null,permissions:null});});
function rejectedLater() {
 let release!:()=>void, fail!:()=>void;
 const entered=new Promise<void>(resolve=>{release=resolve;});
 const adapter:AxiosAdapter=config=>new Promise((_resolve,reject)=>{
  fail=()=>reject(new AxiosError('fixture unauthorized',AxiosError.ERR_BAD_REQUEST,config,undefined,{status:401,statusText:'Unauthorized',data:{error:'fixture unauthorized'},headers:{},config}));
  release();
 });
 return {adapter,entered,fail:()=>fail()};
}
describe('late authorization failures belong to their submitted session',()=>{
 it('does not log out a new user because an old user request returned 401',async()=>{
  useUserStore.setState({token:'old-user-fixture',userId:'old-user',username:'old-user'});
  const pending=rejectedLater();const result=api.get('/assets',{adapter:pending.adapter});await pending.entered;
  useUserStore.setState({token:'new-user-fixture',userId:'new-user',username:'new-user'});
  pending.fail();await expect(result).rejects.toHaveProperty('response.status',401);
  expect(useUserStore.getState().token).toBe('new-user-fixture');
 });
 it('does not discard a replacement administrator session',async()=>{
  useAdminStore.setState({token:'old-admin-fixture',username:'old-admin'});
  const pending=rejectedLater();const result=api.get('/admin/stats',{adapter:pending.adapter});await pending.entered;
  useAdminStore.setState({token:'new-admin-fixture',username:'new-admin'});
  pending.fail();await expect(result).rejects.toHaveProperty('response.status',401);
  expect(useAdminStore.getState().token).toBe('new-admin-fixture');
 });
 it('still revokes the currently rejected user session',async()=>{
  useUserStore.setState({token:'current-fixture',userId:'current-user',username:'current-user'});
  const pending=rejectedLater();const result=api.get('/assets',{adapter:pending.adapter});await pending.entered;
  pending.fail();await expect(result).rejects.toHaveProperty('response.status',401);
  expect(useUserStore.getState().token).toBeNull();
 });
});
