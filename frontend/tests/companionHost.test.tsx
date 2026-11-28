import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FloatingCompanion } from '../src/components/layout/FloatingCompanion';
import { DafeiyuAssistant } from '../src/vendor/dafeiyu/widget';
import { useUserStore } from '../src/store';
const mocks = vi.hoisted(() => ({ mount: vi.fn() }));
vi.mock('../src/vendor/dafeiyu/embed', () => ({ mount: mocks.mount }));
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
type MockPetElement = HTMLDivElement & {
  preferences: { displayName?: string } & Record<string, unknown>;
  configure: ReturnType<typeof vi.fn>;
  setGenerationState: ReturnType<typeof vi.fn>;
  setVisible: ReturnType<typeof vi.fn>;
  open: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
};
const pets: MockPetElement[] = [];
beforeEach(() => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
  vi.stubGlobal('requestIdleCallback', (callback: () => void) => window.setTimeout(callback, 0));
  localStorage.clear(); mocks.mount.mockReset();
  useUserStore.setState({ token: 'token-a', userId: 'owner-a', permissions });
  mocks.mount.mockImplementation(options => {
    const pet = Object.assign(document.createElement('div'), { preferences: options, configure: vi.fn(), setGenerationState: vi.fn(), setVisible: vi.fn(), open: vi.fn(), close: vi.fn() });
    const remove = pet.remove.bind(pet); pet.remove = vi.fn(remove); document.body.append(pet); pets.push(pet); return pet;
  });
});
afterEach(() => { cleanup(); pets.splice(0).forEach(pet => pet.remove()); useUserStore.getState().logout(); vi.unstubAllGlobals(); });
describe('floating companion lifecycle', () => {
  it('uses the saved custom name in the host entry and updates it after renaming', async () => {
    const original = mocks.mount.getMockImplementation()!;
    mocks.mount.mockImplementation(options => {
      const pet = original(options);
      pet.preferences.displayName = '小蓝';
      return pet;
    });
    render(<MemoryRouter><FloatingCompanion /></MemoryRouter>);
    expect(await screen.findByRole('button', { name: '小蓝', exact: true })).toBeInTheDocument();
    pets[0].preferences.displayName = '泡泡';
    act(() => pets[0].dispatchEvent(new CustomEvent('dafeiyu:settings', { detail: { displayName: '泡泡' } })));
    expect(screen.getByRole('button', { name: '泡泡', exact: true })).toBeInTheDocument();
  });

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
  it('does not start the companion when it unmounts before the page is idle', async () => {
    const { unmount } = render(<MemoryRouter><FloatingCompanion /></MemoryRouter>);
    unmount();
    await new Promise(resolve => window.setTimeout(resolve, 10));
    expect(mocks.mount).not.toHaveBeenCalled();
  });

  it('places initially above bottomInset yet allows dragging down to the viewport bottom edge', () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    const loadSpy = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    const pet = new DafeiyuAssistant();
    pet.configure({ endpoint: '/api/companion/chat', assetsBase: '/dafeiyu/pet/', storageKey: 'drag-test-pet', size: 'small', bottomInset: 180, motion: false });
    document.body.append(pet);
    try {
      const area = pet.shadowRoot!.querySelector<HTMLElement>('.pet-area')!;
      const btn = pet.shadowRoot!.querySelector<HTMLButtonElement>('.pet-button')!;
      expect(Number.parseInt(area.style.top, 10)).toBe(900 - (112 + 28) - 180);
      fireEvent.keyDown(btn, { key: 'ArrowDown' });
      fireEvent.keyDown(btn, { key: 'ArrowDown' });
      expect(Number.parseInt(area.style.top, 10)).toBe(900 - (112 + 28) - 180 + 40);
      pet.resetPosition();
      expect(Number.parseInt(area.style.top, 10)).toBe(900 - (112 + 28) - 180);
    } finally {
      pet.remove();
      playSpy.mockRestore();
      pauseSpy.mockRestore();
      loadSpy.mockRestore();
    }
  });
});
