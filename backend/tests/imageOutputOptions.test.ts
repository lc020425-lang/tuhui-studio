import { describe, expect, it } from 'vitest';
import { IMAGE_SCALE_SIZES, validateImageModelPresets, resolveUserImageModelPreset, type ImageModelPresets } from '../src/services/imageModelPresets';
import { openAIImageRequestValues } from '../src/services/aiProviders/customOpenAICompatible';
import { taskRequestFromRecord } from '../src/services/generationRunner';
const presets: ImageModelPresets = { image: { sizes: { '1:1': { width: 1024, height: 1024 } }, quality: 'medium', strength: 0.6, resolutions: ['1k', '2k', '4k'], qualities: ['low', 'medium', 'high', 'standard', 'hd'] } };
describe('per-request output settings', () => {
  it('retains the simplified administrator defaults through validation', () => {
    expect(validateImageModelPresets({ image: { ...presets.image, resolution: '2k', applyQuality: true } }, ['image']).image).toMatchObject({ resolution: '2k', applyQuality: true });
    expect(() => validateImageModelPresets({ image: { ...presets.image, resolution: '8k' } }, ['image'])).toThrow(/resolution/);
  });
  it.each(['1k', '2k', '4k'] as const)('resolves the selected %s tier while keeping model defaults independent', resolution => {
    const before = structuredClone(presets);
    expect(resolveUserImageModelPreset('custom-channel', 'image', '1:1', undefined, presets, { resolution, quality: 'high' })).toMatchObject({ ...IMAGE_SCALE_SIZES[resolution]['1:1'], quality: 'high', strength: 0.6 });
    expect(presets).toEqual(before);
    expect(resolveUserImageModelPreset('custom-channel', 'image', '1:1', undefined, presets, {})).toMatchObject({ width: 1024, height: 1024, quality: 'medium' });
  });
  it('scales a custom ratio and preserves explicitly selected quality', () => {
    const result = resolveUserImageModelPreset('custom-channel', 'image', undefined, '21:9', presets, { resolution: '2k', quality: 'low' });
    expect(result.quality).toBe('low'); expect(result.width).toBeGreaterThan(result.height * 2); expect(result.width % 16).toBe(0);
  });
  it('rejects invalid user choices and known unsupported native tiers', () => {
    expect(() => resolveUserImageModelPreset('custom-channel', 'image', '1:1', undefined, presets, { quality: 'ultra' })).toThrow(/quality/);
    expect(() => resolveUserImageModelPreset('grok', 'grok-imagine-image', '1:1', undefined, { 'grok-imagine-image': presets.image }, { resolution: '4k' })).toThrow(/4K/);
  });
  it('restores the tier and explicit quality after a worker restart', () => {
    const request = taskRequestFromRecord({ id: 'saved', provider: 'custom-channel', model: 'image', prompt: 'cup', negPrompt: '', style: 'default', width: 2048, height: 2048, quality: 'high', storageDir: '', jobPayload: JSON.stringify({ resolution: '2k', qualityOverride: true, qualityPassthrough: true, quality: 'high' }) });
    expect(request).toMatchObject({ resolution: '2k', qualityOverride: true, qualityPassthrough: true, quality: 'high' });
  });
  it('forwards explicit settings to compatible Grok gateways while preserving legacy defaults', () => {
    const options = { model: 'grok-imagine-image', prompt: 'cup', width: 2048, height: 2048, quality: 'high' };
    expect(openAIImageRequestValues({ ...options, resolution: '2k', qualityOverride: true })).toMatchObject({ resolution: '2k', quality: 'high', size: '2048x2048' });
    expect(openAIImageRequestValues(options)).not.toHaveProperty('quality');
    expect(openAIImageRequestValues(options)).not.toHaveProperty('resolution');
  });
  it('keeps legacy resolution defaults while quality follows model capability', () => {
    const legacy = { image: { sizes: { '1:1': { width: 2048, height: 2048 } }, resolution: '2k' as const, quality: 'high' as const } };
    expect(resolveUserImageModelPreset('custom', 'image', '1:1', undefined, legacy, {})).toMatchObject({ width: 2048, quality: 'high' });
    expect(() => resolveUserImageModelPreset('custom', 'image', '1:1', undefined, legacy, { resolution: '4k' })).toThrow(/管理员/);
    // Quality is a model capability, not an administrator permission: an absent list never narrows.
    expect(resolveUserImageModelPreset('custom', 'image', '1:1', undefined, legacy, { quality: 'low' })).toMatchObject({ quality: 'low' });
  });
  it.each([
    { resolutions: ['8k'] }, { resolutions: ['1k', '1k'] }, { resolutions: null },
    { qualities: ['ultra'] }, { qualities: ['high', 'high'] },
    { resolutions: ['1k'], resolution: '4k' }, { qualities: ['low'], quality: 'high' },
  ])('rejects invalid or inconsistent administrator lists %j', patch => {
    expect(() => validateImageModelPresets({ image: { ...presets.image, ...patch } }, ['image'])).toThrow();
  });
  it('saves empty lists as default-only and isolates permissions between models', () => {
    const models = validateImageModelPresets({ first: { ...presets.image, resolutions: ['1k'], qualities: ['medium'] }, second: { ...presets.image, resolutions: [], qualities: [] } }, ['first', 'second']);
    expect(resolveUserImageModelPreset('custom', 'first', '1:1', undefined, models, { resolution: '1k' })).toMatchObject({ width: 1024 });
    expect(() => resolveUserImageModelPreset('custom', 'second', '1:1', undefined, models, { resolution: '1k' })).toThrow(/管理员/);
    expect(resolveUserImageModelPreset('custom', 'second', '1:1', undefined, models, {})).toMatchObject({ width: 1024, quality: 'medium' });
  });

  it('forwards administrator-approved quality tokens for custom model aliases without legacy rewriting', () => {
    const options = { model: 'custom-model-alias', prompt: 'cup', width: 2048, height: 2048, quality: 'low' };
    expect(openAIImageRequestValues({ ...options, qualityPassthrough: true })).toMatchObject({ quality: 'low', size: '2048x2048' });
    expect(openAIImageRequestValues({ ...options, quality: 'high', qualityPassthrough: true })).toHaveProperty('quality', 'high');
    expect(openAIImageRequestValues({ ...options, qualityOverride: true })).toHaveProperty('quality', 'standard');
    expect(openAIImageRequestValues(options)).toHaveProperty('quality', 'standard');
    expect(openAIImageRequestValues({ ...options, quality: 'high' })).toHaveProperty('quality', 'hd');
  });

});
