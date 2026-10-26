import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { imageOutputChoices, type PublicProvider } from '../src/api';
import { ImageOutputControls } from '../src/components/workspace/ImageOutputControls';
import { useGenerateStore, useUserStore } from '../src/store';
const first: PublicProvider = { provider: 'first', models: ['image'], imageOptions: { image: { resolutions: ['1k', '2k', '4k'], qualities: ['low', 'high', 'standard', 'hd'] } } };
const second: PublicProvider = { provider: 'second', models: ['image'], imageOptions: { image: { resolutions: ['1k'], qualities: ['low'] } } };
const resolution = () => screen.getByRole('combobox', { name: '清晰度', exact: true });
const quality = () => screen.getByRole('combobox', { name: '画质', exact: true });
const values = (element: HTMLElement) => within(element).getAllByRole('option').map(option => (option as HTMLOptionElement).value);
beforeEach(() => {
  useUserStore.getState().logout();
  useGenerateStore.getState().setParams({ provider: 'first', model: 'image', prompt: '保留我的描述', outputResolution: undefined, outputQuality: undefined });
});
afterEach(() => { cleanup(); useUserStore.getState().logout(); });
describe('administrator-controlled image output choices', () => {
  it('only renders explicitly allowed options and supports the full quality enum', () => {
    render(<ImageOutputControls provider={first} />);
    expect(values(resolution())).toEqual(['', '1k', '2k', '4k']);
    expect(values(quality())).toEqual(['', 'low', 'high', 'standard', 'hd']);
    fireEvent.change(quality(), { target: { value: 'hd' } });
    expect(imageOutputChoices(first, 'image', useGenerateStore.getState().params)).toEqual({ quality: 'hd' });
  });
  it('keeps unconfigured models on defaults without inventing choices', () => {
    render(<ImageOutputControls provider={{ provider: 'first', models: ['image'] }} />);
    expect(resolution()).toBeDisabled(); expect(quality()).toBeDisabled();
    expect(values(resolution())).toEqual(['']); expect(values(quality())).toEqual(['']);
    expect(imageOutputChoices(undefined, 'image', { outputResolution: '4k', outputQuality: 'high' })).toEqual({});
  });
  it('clears disallowed settings when switching providers with the same model id', async () => {
    useGenerateStore.getState().setParams({ outputResolution: '4k', outputQuality: 'high' });
    const view = render(<ImageOutputControls provider={first} />);
    expect(resolution()).toHaveValue('4k');
    act(() => { useGenerateStore.getState().setParams({ provider: 'second' }); });
    view.rerender(<ImageOutputControls provider={second} />);
    await waitFor(() => expect(useGenerateStore.getState().params.outputResolution).toBeUndefined());
    expect(useGenerateStore.getState().params.outputQuality).toBeUndefined();
    expect(useGenerateStore.getState().params.prompt).toBe('保留我的描述');
    expect(values(resolution())).toEqual(['', '1k']);
    expect(values(quality())).toEqual(['', 'low']);
  });
  it('preserves choices that are still valid for the new model', () => {
    useGenerateStore.getState().setParams({ outputResolution: '1k', outputQuality: 'low' });
    const view = render(<ImageOutputControls provider={first} />);
    view.rerender(<ImageOutputControls provider={second} />);
    expect(resolution()).toHaveValue('1k'); expect(quality()).toHaveValue('low');
  });
  it('does not erase saved options while the provider catalog is still loading', () => {
    useGenerateStore.getState().setParams({ outputResolution: '2k', outputQuality: 'high' });
    const view = render(<ImageOutputControls />);
    expect(useGenerateStore.getState().params.outputResolution).toBe('2k');
    view.rerender(<ImageOutputControls provider={first} />);
    expect(resolution()).toHaveValue('2k'); expect(quality()).toHaveValue('high');
  });
  it('removes revoked choices after a catalog refresh and strips them from submission payloads', async () => {
    useGenerateStore.getState().setParams({ outputResolution: '4k', outputQuality: 'high' });
    const view = render(<ImageOutputControls provider={first} />);
    const restricted = { ...first, imageOptions: { image: { resolutions: [], qualities: [] } } };
    view.rerender(<ImageOutputControls provider={restricted} />);
    await waitFor(() => expect(useGenerateStore.getState().params.outputQuality).toBeUndefined());
    expect(imageOutputChoices(restricted, 'image', { outputResolution: '4k', outputQuality: 'high' })).toEqual({});
    expect(resolution()).toBeDisabled(); expect(quality()).toBeDisabled();
  });
});
