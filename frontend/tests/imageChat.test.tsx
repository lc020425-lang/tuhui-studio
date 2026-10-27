import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Outlet, useLocation } from 'react-router-dom';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { useUserStore } from '../src/store';
vi.mock('../src/components/layout/UserRoute',()=>({UserRoute:()=> <Outlet/>}));
vi.mock('../src/components/layout/AppLayout',()=>({AppLayout:()=> <Outlet/>}));
vi.mock('../src/pages/WorkspacePage',()=>({WorkspacePage:()=> <p>商品出图保留</p>}));
vi.mock('../src/pages/GalleryPage',()=>({GalleryPage:()=> <p>画廊保留</p>}));
import App from '../src/App';
const permissions={canUseWorkspace:true,canUseProductTools:true,canUseProductSuite:true,canUseGallery:true,canUseSharedPresets:true};
function Location(){return <output data-testid="path">{useLocation().pathname+useLocation().search}</output>;}
beforeEach(()=>useUserStore.setState({token:'retirement-test',permissions}));
afterEach(()=>{cleanup();useUserStore.getState().logout();});
describe('retired continuous image chat',()=>{
 it.each(['/image-chat','/image-chat?session=old','/image-chat/sessions/old'])('drops %s instead of keeping a module route',async path=>{
  render(<MemoryRouter initialEntries={[path]}><App/><Location/></MemoryRouter>);
  expect(await screen.findByText('商品出图保留')).toBeInTheDocument();expect(screen.getByTestId('path')).toHaveTextContent(/^\/workspace$/);
 });
 it('uses the allowed gallery fallback when workspace is denied',async()=>{
  useUserStore.setState({permissions:{...permissions,canUseWorkspace:false}});
  render(<MemoryRouter initialEntries={['/image-chat?session=old']}><App/><Location/></MemoryRouter>);
  await waitFor(()=>expect(screen.getByTestId('path')).toHaveTextContent(/^\/gallery$/));expect(await screen.findByText('画廊保留')).toBeInTheDocument();
 });
});
