import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Outlet, useLocation } from 'react-router-dom';
import { useUserStore } from '../src/store';
vi.mock('../src/components/layout/UserRoute', () => ({ UserRoute: () => <Outlet /> }));
vi.mock('../src/components/layout/AppLayout', () => ({ AppLayout: () => <Outlet /> }));
vi.mock('../src/pages/WorkspacePage', () => ({ WorkspacePage: () => <p>现有工作台</p> }));
vi.mock('../src/pages/GalleryPage', () => ({ GalleryPage: () => <p>现有画廊</p> }));
const site = vi.hoisted(() => ({ config: { infinite_canvas_enabled: 'false', infinite_canvas_url: 'https://canvas.example.test' } }));
vi.mock('../src/hooks/usePublicSiteConfig', () => ({ usePublicSiteConfig: () => ({ config: site.config, loading: false }) }));
import App from '../src/App';
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
function Location() { return <output data-testid="current-path">{useLocation().pathname}</output>; }
beforeEach(() => {
  site.config.infinite_canvas_enabled = 'false';
  useUserStore.setState({ token: 'retired-route-test', permissions });
});
afterEach(() => { cleanup(); useUserStore.getState().logout(); });
describe('infinite canvas routing', () => {
  it('keeps the current canvas route and explains when it is disabled', async () => {
    render(<MemoryRouter initialEntries={['/canvas']}><App /><Location /></MemoryRouter>);
    expect(await screen.findByText('无限画布暂未启用')).toBeInTheDocument();
    expect(screen.getByTestId('current-path')).toHaveTextContent('/canvas');
    expect(screen.queryByTitle('无限画布')).not.toBeInTheDocument();
  });
  it('embeds the configured canvas only when enabled', async () => {
    site.config.infinite_canvas_enabled = 'true';
    render(<MemoryRouter initialEntries={['/canvas']}><App /><Location /></MemoryRouter>);
    expect(await screen.findByTitle('无限画布')).toHaveAttribute('src', site.config.infinite_canvas_url);
    expect(screen.getByTestId('current-path')).toHaveTextContent('/canvas');
  });
  it('still requires workspace permission when canvas is enabled', async () => {
    site.config.infinite_canvas_enabled = 'true';
    useUserStore.setState({ permissions: { ...permissions, canUseWorkspace: false } });
    render(<MemoryRouter initialEntries={['/canvas']}><App /><Location /></MemoryRouter>);
    expect(await screen.findByText('现有画廊')).toBeInTheDocument();
    expect(screen.getByTestId('current-path')).toHaveTextContent('/gallery');
    expect(screen.queryByTitle('无限画布')).not.toBeInTheDocument();
  });
});
describe('removed creation modules', () => {
  it.each(['/canvas/old-project', '/asset-library', '/asset-library/old-asset', '/inspiration'])('drops the retired path %s instead of keeping a module route', async path => {
    render(<MemoryRouter initialEntries={[path]}><App /><Location /></MemoryRouter>);
    await screen.findByText('现有工作台');
    expect(screen.getByTestId('current-path')).toHaveTextContent('/workspace');
  });
  it('uses an allowed fallback for a user without workspace permissions', async () => {
    useUserStore.setState({ permissions: { ...permissions, canUseWorkspace: false } });
    render(<MemoryRouter initialEntries={['/canvas/old-project']}><App /><Location /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('current-path')).toHaveTextContent('/gallery'));
    expect(await screen.findByText('现有画廊')).toBeInTheDocument();
  });
});
