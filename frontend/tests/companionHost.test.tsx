import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FloatingCompanion } from '../src/components/layout/FloatingCompanion';
import { useUserStore } from '../src/store';
const mocks = vi.hoisted(() => ({ mount: vi.fn() }));
vi.mock('../src/vendor/dafeiyu/embed', () => ({ mount: mocks.mount }));
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
const pets: any[] = [];
beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
  localStorage.clear(); mocks.mount.mockReset();
  useUserStore.setState({ token: 'token-a', userId: 'owner-a', permissions });
  mocks.mount.mockImplementation(options => {
    const pet = Object.assign(document.createElement('div'), { preferences: options, configure: vi.fn(), setGenerationState: vi.fn(), setVisible: vi.fn(), open: vi.fn(), close: vi.fn() });
    const remove = pet.remove.bind(pet); pet.remove = vi.fn(remove); document.body.append(pet); pets.push(pet); return pet;
  });
});
afterEach(() => { cleanup(); pets.splice(0).forEach(pet => pet.remove()); useUserStore.getState().logout(); vi.unstubAllGlobals(); });
describe('floating companion lifecycle', () => {
  it('mounts one account-scoped instance and removes it on logout', async () => {
    render(<MemoryRouter><FloatingCompanion /></MemoryRouter>);
    await waitFor(() => expect(mocks.mount).toHaveBeenCalledOnce());
    expect(mocks.mount.mock.calls[0][0]).toMatchObject({ storageKey: 'tuhui:dafeiyu:v1:account:owner-a', endpoint: '/api/companion/chat', lockedEndpoint: true });
    fireEvent.click(screen.getByRole('button', { name: '大肥鱼' })); await waitFor(() => expect(pets[0].open).toHaveBeenCalledOnce());
    act(() => useUserStore.getState().logout());
    expect(pets[0].remove).toHaveBeenCalled(); expect(screen.queryByRole('button')).toBeNull();
  });
  it('recreates the widget under a new key after an account switch and hides it when permission is absent', async () => {
    render(<MemoryRouter><FloatingCompanion /></MemoryRouter>);
    await waitFor(() => expect(mocks.mount).toHaveBeenCalledOnce());
    act(() => useUserStore.setState({ token: 'token-b', userId: 'owner-b', permissions }));
    await waitFor(() => expect(mocks.mount).toHaveBeenCalledTimes(2));
    expect(pets[0].remove).toHaveBeenCalled();
    expect(mocks.mount.mock.calls[1][0].storageKey).toBe('tuhui:dafeiyu:v1:account:owner-b');
    act(() => useUserStore.setState({ permissions: { ...permissions, canUseWorkspace: false } }));
    expect(pets[1].remove).toHaveBeenCalled();
  });
});
