import {afterEach,describe,expect,it} from 'vitest';
import {useAdminStore,useUserStore} from '../src/store';
const permissions={canUseWorkspace:true,canUseProductTools:true,canUseProductSuite:true,canUseGallery:true,canUseSharedPresets:true};
afterEach(()=>{useUserStore.getState().logout();useAdminStore.getState().logout();});
describe('one canonical authenticated profile',()=>{
 it('hydrates administrator navigation from current server roles, not a persisted admin token',()=>{
  useUserStore.getState().setAuth('current-session','member');useAdminStore.getState().setAuth('unrelated-old-session','old');
  useUserStore.getState().applyProfile('current-session',{id:'member-id',username:'member',permissions,roles:['operator'],isAdmin:false});
  expect(useAdminStore.getState().token).toBeNull();
 });
 it('uses the same current bearer for both applications only for a verified admin role',()=>{
  useUserStore.getState().setAuth('canonical-session','admin');
  useUserStore.getState().applyProfile('canonical-session',{id:'admin-id',username:'admin',permissions,roles:['operator','admin'],isAdmin:true});
  expect(useAdminStore.getState().token).toBe('canonical-session');
 });
 it('late profile data cannot resurrect an administrator after switching accounts',()=>{
  useUserStore.getState().setAuth('old-session','old');useUserStore.getState().setAuth('new-session','new');
  expect(useUserStore.getState().applyProfile('old-session',{id:'old-id',username:'old',permissions,roles:['admin'],isAdmin:true})).toBe(false);
  expect(useAdminStore.getState().token).toBeNull();
 });
});
