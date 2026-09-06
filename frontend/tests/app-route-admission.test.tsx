import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import App from '../src/App';
import { getCurrentUser, getRuntimeStatus } from '../src/api';
import { useAdminStore, useUserStore } from '../src/store';

vi.mock('../src/api',()=>({getCurrentUser:vi.fn(),getRuntimeStatus:vi.fn()}));
vi.mock('../src/components/layout/AppLayout',async()=>{const {Outlet}=await import('react-router-dom');return {AppLayout:()=> <Outlet/>};});
vi.mock('../src/pages/AssetsPage',()=>({AssetsPage:()=> <h1>资产路由已进入</h1>}));
vi.mock('../src/pages/GalleryPage',()=>({GalleryPage:()=> <h1>图库路由已进入</h1>}));
vi.mock('../src/pages/CreateStudioPage',()=>({CreateStudioPage:()=> <h1>创作路由已进入</h1>}));
vi.mock('../src/pages/AdminDashboard',()=>({AdminDashboard:()=> <h1>统一管理端已进入</h1>}));
vi.mock('../src/pages/NoAccessPage',()=>({NoAccessPage:()=> <h1>无权限路由已进入</h1>}));
vi.mock('../src/pages/UserLoginPage',()=>({UserLoginPage:()=> <h1>登录路由已进入</h1>}));
const none={canUseWorkspace:false,canUseProductTools:false,canUseProductSuite:false,canUseGallery:false,canUseSharedPresets:false};
afterEach(()=>{cleanup();vi.clearAllMocks();});
beforeEach(()=>{
 useAdminStore.setState({token:null,username:null});
 useUserStore.setState({token:null,username:null,userId:null,permissions:null});
 vi.mocked(getRuntimeStatus).mockResolvedValue({active:0,limit:4,queued:0});
});
function member(permissions:typeof none) {
 useUserStore.setState({token:'route-fixture-token',username:'route-fixture',userId:'route-fixture-id',permissions:null});
 vi.mocked(getCurrentUser).mockResolvedValue({id:'route-fixture-id',username:'route-fixture',roles:['operator'],isAdmin:false,permissions,dailyGenerationQuota:50,quota:{used:0,limit:50,remaining:50},createdAt:'2026-01-01T00:00:00Z'});
}
function open(path:string) {render(<MemoryRouter initialEntries={[path]}><App/></MemoryRouter>);}

describe('actual application route admission',()=>{
 it('permits gallery-only members to use formal assets',async()=>{
  member({...none,canUseGallery:true});open('/asset-library');
  expect(await screen.findByRole('heading',{name:'资产路由已进入'})).toBeInTheDocument();
 });
 it('permits creators to use the new formal-asset endpoint',async()=>{
  member({...none,canUseWorkspace:true});open('/asset-library');
  expect(await screen.findByRole('heading',{name:'资产路由已进入'})).toBeInTheDocument();
 });
 it('does not trust a persisted administrator hint over the current server role',async()=>{
  member({...none,canUseWorkspace:true});useAdminStore.setState({token:'unrelated-admin-hint',username:'old-admin'});open('/admin/dashboard');
  expect(await screen.findByRole('heading',{name:'无权限路由已进入'})).toBeInTheDocument();
  expect(screen.queryByRole('heading',{name:'统一管理端已进入'})).not.toBeInTheDocument();
 });
 it('uses a verified canonical administrator profile to enter the standalone management app',async()=>{
  member({...none,canUseWorkspace:true});
  vi.mocked(getCurrentUser).mockResolvedValue({id:'route-fixture-id',username:'route-fixture',roles:['admin'],isAdmin:true,permissions:{...none,canUseWorkspace:true},dailyGenerationQuota:50,quota:{used:0,limit:50,remaining:50},createdAt:'2026-01-01T00:00:00Z'});
  open('/admin/dashboard');expect(await screen.findByRole('heading',{name:'统一管理端已进入'})).toBeInTheDocument();
  expect(useAdminStore.getState().token).toBe(useUserStore.getState().token);
 });
 it('never polls internal runtime counters on the public login route',async()=>{
  open('/login');await screen.findByRole('heading',{name:'登录路由已进入'});
  expect(getRuntimeStatus).not.toHaveBeenCalled();
 });
 it('routes an invalidated current session back to login without a browser reload',async()=>{
  member({...none,canUseGallery:true});open('/asset-library');
  await screen.findByRole('heading',{name:'资产路由已进入'});
  act(()=>useUserStore.getState().logout());
  expect(await screen.findByRole('heading',{name:'登录路由已进入'})).toBeInTheDocument();
 });
});
