import {cleanup,render,screen} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {MemoryRouter,Routes,Route} from 'react-router-dom';
import {AppLayout} from '../src/components/layout/AppLayout';
vi.mock('../src/api',async(importOriginal)=>({...await importOriginal<typeof import('../src/api')>(),getPublicSiteConfig:vi.fn().mockResolvedValue({}),getRuntimeStatus:vi.fn().mockResolvedValue({active:0,queued:0,limit:4})}));
vi.mock('../src/features/identity/HandoffManagement',()=>({HandoffManagement:()=> <h2>明确资料交接测试</h2>}));
vi.mock('../src/features/identity/MemberManagement',()=>({MemberManagement:()=> <h2>统一成员测试</h2>}));
vi.mock('../src/features/identity/InvitationManagement',()=>({InvitationManagement:()=> <h2>统一邀请测试</h2>}));
import {AdminDashboard} from '../src/pages/AdminDashboard';
afterEach(cleanup);
it('does not mount light identity surfaces beneath legacy dark administrator selectors',async()=>{
 render(<MemoryRouter initialEntries={['/admin-embedded?tab=members']}><AdminDashboard embedded /></MemoryRouter>);
 const heading=await screen.findByRole('heading',{name:'统一成员测试'});
 expect(heading.closest('.admin-shell')).toBeNull();
 expect(screen.getByRole('heading',{name:'统一邀请测试'})).toBeInTheDocument();
});

it('does not wrap the new member route in the old application-wide theme scope',async()=>{
 render(<MemoryRouter initialEntries={['/admin-embedded?tab=members']}><Routes><Route element={<AppLayout />}><Route path="/admin-embedded" element={<AdminDashboard embedded />} /></Route></Routes></MemoryRouter>);
 expect((await screen.findByRole('heading',{name:'统一成员测试'})).closest('.ai-app-shell')).toBeNull();
});
