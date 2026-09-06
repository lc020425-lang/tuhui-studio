import type { UserPermissions } from '../../api';

export type StudioNavIcon = 'create' | 'quick' | 'canvas' | 'projects' | 'assets' | 'skills' | 'video' | 'tools' | 'suite' | 'gallery' | 'admin' | 'platform';
export interface StudioNavItem { to: string; label: string; icon: StudioNavIcon }
export interface StudioNavGroup { label: string; secondary?: boolean; items: StudioNavItem[] }
type Permission = keyof UserPermissions;
interface Rule extends StudioNavItem { permission?: Permission; anyPermission?: readonly Permission[]; admin?: boolean; member?: boolean }
const groups: Array<{ label: string; secondary?: boolean; items: Rule[] }> = [
  { label: '创作', items: [
    { to: '/create', label: '创作 Agent', icon: 'create', permission: 'canUseWorkspace' },
    { to: '/workspace', label: '快速生图', icon: 'quick', permission: 'canUseWorkspace' },
    { to: '/canvas', label: '精修画布', icon: 'canvas', permission: 'canUseWorkspace' },
  ] },
  { label: '项目', items: [{ to: '/projects', label: '产品项目', icon: 'projects', permission: 'canUseWorkspace' }] },
  { label: '资产', items: [{ to: '/asset-library', label: '资产库', icon: 'assets', anyPermission: ['canUseWorkspace', 'canUseGallery'] }, {to:'/skills',label:'我的 Skill',icon:'skills',member:true}] },
  { label: '更多工具', secondary: true, items: [
    { to: '/video', label: 'AI 视频', icon: 'video', permission: 'canUseWorkspace' },
    { to: '/product-tools', label: '产品工具', icon: 'tools', permission: 'canUseProductTools' },
    { to: '/product-suite', label: '电商视觉工坊', icon: 'suite', permission: 'canUseProductSuite' },
    { to: '/gallery', label: '历史画廊', icon: 'gallery', permission: 'canUseGallery' },
  ] },
  { label: '管理', items: [
    { to: '/admin-embedded?tab=overview', label: '管理后台', icon: 'admin', admin: true },
    { to: '/platform-admin', label: '平台管理', icon: 'platform', admin: true },
  ] },
];

export function getStudioNavigation(permissions: UserPermissions | null, isAdmin: boolean): StudioNavGroup[] {
  if (!permissions) return [];
  return groups.map(group => ({
    label: group.label, secondary: group.secondary,
    items: group.items.filter(item => item.admin ? isAdmin : item.member ? true : item.anyPermission ? item.anyPermission.some(key => permissions[key]) : Boolean(item.permission && permissions[item.permission]))
      .map(({ to, label, icon }) => ({ to, label, icon })),
  })).filter(group => group.items.length > 0);
}

export function getMobileNavigation(permissions: UserPermissions | null): StudioNavItem[] {
  if (!permissions) return [];
  const links: StudioNavItem[] = [];
  if (permissions.canUseWorkspace) links.push({ to: '/create', label: '生图', icon: 'create' });
  if (permissions.canUseGallery || permissions.canUseWorkspace) links.push({ to: '/asset-library', label: '资产', icon: 'assets' });
  return links;
}
