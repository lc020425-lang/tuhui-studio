import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { StudioShell } from '../src/components/studio-shell/StudioShell';
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
afterEach(cleanup);
function mount(isAdmin=false, pathname='/projects') {
  return render(<MemoryRouter initialEntries={[pathname]}><StudioShell siteName="产品视觉测试" title="产品项目" username="fixture-user" permissions={permissions} isAdmin={isAdmin}
    status={<span>状态数据尚未连接</span>} accountControls={<button>账户设置</button>}><p>真实页面内容槽</p></StudioShell></MemoryRouter>);
}

describe('StudioShell navigation and real mobile menu', () => {
  it('groups existing routes and keeps management out of member navigation', () => {
    mount();
    const navigation=screen.getByRole('navigation',{name:'主要导航'});
    expect(within(navigation).getByRole('link',{name:'产品项目'})).toHaveAttribute('href','/projects');
    expect(within(navigation).queryByRole('link',{name:'管理后台'})).not.toBeInTheDocument();
    expect(screen.getByText('真实页面内容槽')).toBeInTheDocument();
  });
  it('opens a labeled mobile navigation dialog and closes on Escape', async () => {
    mount(true);
    const trigger=screen.getByRole('button',{name:'打开导航'});
    trigger.focus(); fireEvent.click(trigger);
    const dialog=await screen.findByRole('dialog',{name:'工作台导航'});
    expect(within(dialog).getByRole('link',{name:'管理后台'})).toBeInTheDocument();
    fireEvent.keyDown(dialog,{key:'Escape'});
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
  it('uses actual route links for the two mobile primary entries', () => {
    mount();
    const mobile=screen.getByRole('navigation',{name:'手机主要入口'});
    expect(within(mobile).getByRole('link',{name:'生图'})).toHaveAttribute('href','/create');
    expect(within(mobile).getByRole('link',{name:'资产'})).toHaveAttribute('href','/asset-library');
  });
  it('keeps all real embedded management sections reachable from the new shell', () => {
    mount(true, '/admin-embedded?tab=accounts');
    const admin=screen.getByRole('navigation',{name:'管理功能'});
    expect(within(admin).getByRole('link',{name:'消耗与额度'})).toHaveAttribute('aria-current','page');
    expect(within(admin).getByRole('link',{name:'成员与邀请'})).toHaveAttribute('href','/admin-embedded?tab=members');
    expect(within(admin).getByRole('link',{name:'模型配置'})).toHaveAttribute('href','/admin-embedded?tab=providers');
    expect(within(admin).getByRole('link',{name:'站点设置'})).not.toHaveAttribute('aria-current');
  });

  it('closes mobile navigation after selecting a task on the same route', async () => {
    function SameRouteAction() { const navigate=useNavigate(); return <button onClick={()=>navigate('/workspace')}>选择当前工作台任务</button>; }
    render(<MemoryRouter initialEntries={['/workspace']}><StudioShell siteName="测试" title="快速生图" username="fixture" permissions={permissions} isAdmin={false} secondaryControls={<SameRouteAction/>}><p>工作台内容</p></StudioShell></MemoryRouter>);
    fireEvent.click(screen.getByRole('button',{name:'打开导航'}));
    const drawer=await screen.findByRole('dialog',{name:'工作台导航'});
    fireEvent.click(within(drawer).getByRole('button',{name:'选择当前工作台任务'}));
    await waitFor(()=>expect(screen.queryByRole('dialog',{name:'工作台导航'})).not.toBeInTheDocument());
  });
  it('publishes the measured reserved chrome height for the legacy canvas', () => {
    const original=HTMLElement.prototype.getBoundingClientRect;
    const rect=vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){
      if(this.tagName==='HEADER') return new DOMRect(0,0,1000,92);
      return original.call(this);
    });
    try {
      mount();const shell=screen.getByText('真实页面内容槽').closest('[data-studio-ui]');
      expect((shell as HTMLElement).style.getPropertyValue('--app-header-track-height')).toBe('92px');
    } finally { rect.mockRestore(); }
  });
});
