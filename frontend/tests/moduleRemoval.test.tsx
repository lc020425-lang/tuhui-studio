import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Outlet, useLocation } from 'react-router-dom';
import { useUserStore } from '../src/store';
vi.mock('../src/components/layout/UserRoute', () => ({ UserRoute: () => <Outlet /> }));
vi.mock('../src/components/layout/AppLayout', () => ({ AppLayout: () => <Outlet /> }));
vi.mock('../src/pages/WorkspacePage', () => ({ WorkspacePage: () => <p>现有工作台</p> }));
vi.mock('../src/pages/GalleryPage', () => ({ GalleryPage: () => <p>现有画廊</p> }));
import App from '../src/App';
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
function Location() { return <output data-testid="current-path">{useLocation().pathname}</output>; }
beforeEach(() => { useUserStore.setState({ token: 'retired-route-test', permissions }); });
afterEach(() => { cleanup(); useUserStore.getState().logout(); });
describe('removed creation modules', () => {
  it.each(['/canvas', '/canvas/old-project', '/asset-library', '/asset-library/old-asset', '/inspiration'])('drops the retired path %s instead of keeping a module route', async path => {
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
