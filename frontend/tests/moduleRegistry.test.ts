import { describe, expect, it, vi } from 'vitest';
import { createModuleRegistry, type FeatureManifest } from '../src/core/modules/registry';
import { featureRegistry } from '../src/modules';
import type { UserPermissions } from '../src/core/auth/contracts';

const denied: UserPermissions = { canUseWorkspace: false, canUseGallery: false, canUseProductTools: false, canUseProductSuite: false, canUseSharedPresets: false };
const allowed = { ...denied, canUseWorkspace: true, canUseGallery: true };
const load = vi.fn(async () => ({ default: () => null }));
const base: FeatureManifest = { id: 'test', path: '/test', title: 'Test', layout: 'application', access: { session: 'user' }, load };
const options = { noAccessPath: '/no-access', reservedPaths: ['/admin/login'] };
const fixtures = (): FeatureManifest[] => [
  { ...base, id: 'no-access', path: '/no-access' },
  { ...base, defaultOrder: 10 },
];

describe('feature registry', () => {
  it('keeps the established default priority and does not gate compression', () => {
    expect(featureRegistry.defaultPath(null)).toBe('/no-access');
    expect(featureRegistry.defaultPath(denied)).toBe('/image-compress');
    expect(featureRegistry.defaultPath({ ...denied, canUseGallery: true })).toBe('/gallery');
    expect(featureRegistry.defaultPath(allowed)).toBe('/workspace');
  });
  it('preserves desktop/mobile order, conditional canvas and personal labels', () => {
    expect(featureRegistry.navigation({ permissions: allowed }).map(x => [x.to, x.group])).toEqual([
      ['/workspace', 'core'],
      ['/gemini-studio', 'core'],
      ['/model-design', 'tools'],
      ['/agent', 'tools'],
      ['/mask-edit', 'tools'],
      ['/video', 'tools'],
      ['/gallery', 'utility'],
      ['/image-compress', 'utility'],
    ]);
    expect(featureRegistry.navigation({ permissions: allowed, canvasEnabled: true }).map(x => x.to)).toEqual([
      '/workspace', '/gemini-studio', '/model-design', '/agent', '/mask-edit', '/video', '/canvas', '/gallery', '/image-compress',
    ]);
    expect(featureRegistry.navigation({ permissions: allowed, canvasEnabled: true }, true).map(x => x.to)).toEqual([
      '/workspace', '/agent', '/mask-edit', '/video', '/gallery',
    ]);
    expect(featureRegistry.navigation({ permissions: denied, canvasEnabled: true }).map(x => x.to)).toEqual(['/image-compress']);
    expect(featureRegistry.title('/gallery', 'Brand', true)).toBe('个人画廊');
    expect(featureRegistry.title('/no-access', 'Brand')).toBe('Brand');
    expect(featureRegistry.title('/unknown', 'Brand')).toBe('Brand');
  });
  it('keeps canvas route authorization independent of navigation visibility', () => {
    expect(featureRegistry.entries.find(x => x.path === '/canvas')?.access).toEqual({ session: 'user', permission: 'canUseWorkspace' });
    expect(featureRegistry.entries.find(x => x.path === '/platform-admin')?.access).toEqual({ session: 'user-and-admin' });
    expect(featureRegistry.canAccessPath('/canvas', { permissions: allowed, canvasEnabled: false })).toBe(false);
    expect(featureRegistry.canAccessPath('/canvas', { permissions: allowed, canvasEnabled: true })).toBe(true);
    expect(featureRegistry.canAccessPath('/canvas', { permissions: denied, canvasEnabled: true })).toBe(false);
  });
  it('supports adding and removing a custom application module without modifying core', () => {
    const customModule: FeatureManifest = {
      id: 'batch-watermark',
      path: '/batch-watermark',
      title: '批量水印',
      layout: 'application',
      access: { session: 'user', permission: 'canUseWorkspace' },
      load,
      nav: { icon: () => null, group: 'utility', order: 95 },
    };
    const extended = createModuleRegistry([...fixtures(), customModule], options);
    expect(extended.navigation({ permissions: allowed }).map(item => item.to)).toContain('/batch-watermark');
    expect(extended.canAccessPath('/batch-watermark', { permissions: allowed })).toBe(true);
    expect(extended.canAccessPath('/batch-watermark', { permissions: denied })).toBe(false);

    const baseRegistry = createModuleRegistry(fixtures(), options);
    expect(baseRegistry.canAccessPath('/batch-watermark', { permissions: allowed })).toBe(false);
  });
  it('compiles metadata without loading pages and snapshots caller-owned declarations', () => {
    load.mockClear();
    const input = fixtures();
    const settings = { noAccessPath: '/no-access' };
    const registry = createModuleRegistry(input, settings);
    input[1] = { ...base, path: '/changed' };
    settings.noAccessPath = '/changed';
    expect(registry.defaultPath(null)).toBe('/no-access');
    expect(registry.defaultPath(denied)).toBe('/test');
    registry.navigation({ permissions: denied });
    registry.title('/test', 'Brand');
    expect(load).not.toHaveBeenCalled();
    expect(Object.isFrozen(registry.entries)).toBe(true);
    expect(Object.isFrozen(registry.entries[0].access)).toBe(true);
  });
  it.each([
    [{ ...base }, 'duplicate id'],
    [{ ...base, id: 'second' }, 'duplicate path'],
    [{ ...base, id: 'reserved', path: '/admin/login' }, 'duplicate path'],
    [{ ...base, id: 'wildcard', path: '/test/*' }, 'invalid or duplicate path'],
    [{ ...base, id: 'bad-layout', path: '/bad-layout', layout: 'standalone' }, 'session and layout disagree'],
    [{ ...base, id: 'bad-admin', path: '/bad-admin', layout: 'admin', access: { session: 'admin' } }, 'admin pages must be below'],
    [{ ...base, id: 'bypass', path: '/admin/bypass' }, 'non-admin pages cannot claim'],
    [{ ...base, id: 'unknown', path: '/unknown', access: { session: 'unknown' } }, 'session and layout disagree'],
    [{ ...base, id: 'bad-permission', path: '/bad-permission', access: { session: 'user', permission: 'unknown' } }, 'unknown permission'],
    [{ ...base, id: 'bad-default', path: '/bad-default', defaultOrder: 10 }, 'duplicate default order'],
    [{ ...base, id: 'bad-nav', path: '/bad-nav', nav: { icon: () => null, order: -1, group: 'core' } }, 'invalid navigation order'],
  ])('rejects invalid declarations %#', (entry, message) => {
    // Deliberately malformed build-time input exercises runtime validation as well as TS contracts.
    expect(() => createModuleRegistry([...fixtures(), entry as FeatureManifest], options)).toThrow(message);
  });
  it('requires an unrestricted no-access page and a reachable default fallback', () => {
    expect(() => createModuleRegistry([base], options)).toThrow('no-access page');
    expect(() => createModuleRegistry(fixtures().map(x => ({ ...x, defaultOrder: undefined })), options)).toThrow('unrestricted default');
  });
});
