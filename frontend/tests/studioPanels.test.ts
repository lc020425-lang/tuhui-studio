import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useStudioPanels } from '../src/features/studio/useStudioPanels';

afterEach(() => { vi.unstubAllGlobals(); });

it('starts narrow editors unobstructed, shows one drawer at a time and restores the wide layout', () => {
  const screen = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal('matchMedia', () => screen);
  const { result, unmount } = renderHook(useStudioPanels);
  const open = () => [result.current.leftOpen, result.current.rightOpen];
  expect(open()).toEqual([false, false]);
  act(() => result.current.toggle('left'));
  expect(open()).toEqual([true, false]);
  act(() => result.current.toggle('right'));
  expect(open()).toEqual([false, true]);
  act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  expect(open()).toEqual([false, false]);
  const resize = (compact: boolean) => act(() => {
    screen.matches = compact;
    screen.dispatchEvent(new Event('change'));
  });
  resize(false);
  expect(open()).toEqual([true, true]);
  act(() => result.current.toggle('right'));
  resize(true);
  expect(open()).toEqual([false, false]);
  resize(false);
  expect(open()).toEqual([true, false]);
  unmount();
});
