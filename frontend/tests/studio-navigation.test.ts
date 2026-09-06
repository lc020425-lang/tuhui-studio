import { describe, expect, it } from 'vitest';
import type { UserPermissions } from '../src/api';
import { getStudioNavigation, getMobileNavigation } from '../src/components/studio-shell/navigation';

const none: UserPermissions = { canUseWorkspace: false, canUseProductTools: false, canUseProductSuite: false, canUseGallery: false, canUseSharedPresets: false };
const paths = (value: ReturnType<typeof getStudioNavigation>) => value.flatMap(group => group.items.map(item => item.to));

describe('studio navigation uses the same capabilities as existing routes', () => {
  it('does not expose business or mobile links before permissions load', () => {
    expect(getStudioNavigation(null, false)).toEqual([]);
    expect(getMobileNavigation(null)).toEqual([]);
  });
  it('all authenticated members can manage their own declarative Skills without a generation flag',()=>{
    expect(paths(getStudioNavigation(none,false))).toContain('/skills');
  });
  it('gallery-only members can reach assets, not creation or administration', () => {
    const permissions = { ...none, canUseGallery: true };
    expect(paths(getStudioNavigation(permissions, false))).toContain('/asset-library');
    expect(paths(getStudioNavigation(permissions, false))).not.toContain('/create');
    expect(paths(getStudioNavigation(permissions, false)).some(path => path.includes('admin'))).toBe(false);
    expect(getMobileNavigation(permissions).map(item => item.to)).toEqual(['/asset-library']);
  });
  it('creators receive formal assets without granting access to historical gallery', () => {
    const permissions = { ...none, canUseWorkspace: true };
    expect(paths(getStudioNavigation(permissions, false))).toContain('/create');
    expect(paths(getStudioNavigation(permissions, false))).toContain('/asset-library');
    expect(paths(getStudioNavigation(permissions, false))).not.toContain('/gallery');
    expect(getMobileNavigation(permissions).map(item => item.to)).toEqual(['/create', '/asset-library']);
  });
  it('preserves legacy secondary tools and exposes administration only when authorized', () => {
    const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
    const groups = getStudioNavigation(permissions, true);
    expect(groups.map(group => group.label)).toEqual(['创作', '项目', '资产', '更多工具', '管理']);
    expect(paths(groups)).toEqual(expect.arrayContaining(['/video', '/product-tools', '/product-suite', '/gallery', '/platform-admin', '/admin-embedded?tab=overview']));
    expect(getMobileNavigation(permissions).map(item => item.label)).toEqual(['生图', '资产']);
    expect(paths(groups)).toContain('/skills');
    expect(paths(groups).some(path => /review/.test(path))).toBe(false);
  });
});
