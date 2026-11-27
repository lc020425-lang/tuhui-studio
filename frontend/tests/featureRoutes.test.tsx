import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Outlet, useLocation } from 'react-router-dom';
import { useAdminStore, useUserStore } from '../src/store';
const api = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock('../src/api', () => api);
vi.mock('../src/components/layout/AppLayout', () => ({ AppLayout: () => <Outlet /> }));
vi.mock('../src/pages/WorkspacePage', () => ({ WorkspacePage: () => <p>page-workspace</p> }));
vi.mock('../src/pages/GeminiStudioPage', () => ({ GeminiStudioPage: () => <p>page-gemini-studio</p> }));
vi.mock('../src/pages/ModelDesignPage', () => ({ ModelDesignPage: () => <p>page-model-design</p> }));
vi.mock('../src/pages/AgentPage', () => ({ AgentPage: () => <p>page-agent</p> }));
vi.mock('../src/pages/MaskEditPage', () => ({ MaskEditPage: () => <p>page-mask</p> }));
vi.mock('../src/pages/VideoPage', () => ({ VideoPage: () => <p>page-video</p> }));
vi.mock('../src/pages/InfiniteCanvasPage', () => ({ InfiniteCanvasPage: () => <p>page-canvas</p> }));
vi.mock('../src/pages/GalleryPage', () => ({ GalleryPage: () => <p>page-gallery</p> }));
vi.mock('../src/pages/ImageCompressPage', () => ({ ImageCompressPage: () => <p>page-compress</p> }));
vi.mock('../src/pages/UserLoginPage', () => ({ UserLoginPage: () => <p>page-login</p> }));
vi.mock('../src/pages/NoAccessPage', () => ({ NoAccessPage: () => <p>page-no-access</p> }));
vi.mock('../src/pages/AdminDashboard', () => ({ AdminDashboard: () => <p>page-admin</p> }));
vi.mock('../src/pages/PlatformAdminPage', () => ({ PlatformAdminPage: () => <p>page-platform</p> }));
import App from '../src/App';
const allowed = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
function Location() { const value = useLocation(); return <output data-testid="location">{value.pathname + value.search}</output>; }
function at(path: string) { render(<MemoryRouter initialEntries={[path]}><App /><Location /></MemoryRouter>); }
beforeEach(() => {
  useAdminStore.getState().logout();
  useUserStore.getState().logout();
  api.getCurrentUser.mockImplementation(async () => ({ id: 'u1', username: 'alice', permissions: useUserStore.getState().permissions || allowed }));
});
afterEach(cleanup);
function user(workspace = true, gallery = true) {
  useUserStore.getState().setAuth('user-fixture', 'alice');
  useUserStore.getState().applyProfile('user-fixture', { id: 'u1', username: 'alice', permissions: { ...allowed, canUseWorkspace: workspace, canUseGallery: gallery } });
}

describe('registered pages through real shell guards', () => {
  it.each(['/workspace', '/gemini-studio', '/model-design', '/agent', '/mask-edit', '/video', '/canvas', '/gallery', '/image-compress', '/platform-admin'])('requires a user session for %s', async path => {
    at(path);
    expect(await screen.findByText('page-login')).toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toBe('/login?redirect=' + encodeURIComponent(path));
  });
  it.each(['/workspace', '/gemini-studio', '/model-design', '/agent', '/mask-edit', '/video', '/canvas'])('enforces workspace permission on %s', async path => {
    user(false); at(path);
    expect(await screen.findByText('page-gallery')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/gallery');
  });
  it('keeps compression as the permissionless default and legacy suite destination', async () => {
    user(false, false); at('/product-suite');
    expect(await screen.findByText('page-compress')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/image-compress');
  });
  it('guards gallery independently and uses workspace as its fallback', async () => {
    user(true, false); at('/gallery');
    expect(await screen.findByText('page-workspace')).toBeInTheDocument();
  });
  it.each([false, true])('requires both sessions for embedded platform admin (admin=%s)', async admin => {
    user(); if (admin) useAdminStore.getState().setAuth('admin-fixture', 'admin');
    at('/platform-admin');
    expect(await screen.findByText(admin ? 'page-platform' : 'page-workspace')).toBeInTheDocument();
  });
  it('allows a standalone admin session without a user session', async () => {
    useAdminStore.getState().setAuth('admin-fixture', 'admin'); at('/admin');
    expect(await screen.findByText('page-admin')).toBeInTheDocument();
    expect(api.getCurrentUser).not.toHaveBeenCalled();
  });
  it('rejects a user-only admin visit without a redirect loop', async () => {
    user(); at('/admin/dashboard');
    expect(await screen.findByText('page-no-access')).toBeInTheDocument();
  });
  it('preserves the legacy admin login redirect', async () => {
    at('/admin/login');
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/login?redirect=/admin/dashboard'));
    expect(await screen.findByText('page-login')).toBeInTheDocument();
  });
});
