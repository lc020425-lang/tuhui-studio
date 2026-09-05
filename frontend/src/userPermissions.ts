import type { UserPermissions } from './api';

type ModulePermission = Exclude<keyof UserPermissions, 'canUseSharedPresets'>;

const USER_MODULES: Array<{
  permission: ModulePermission;
  path: string;
  label: string;
}> = [
  { permission: 'canUseWorkspace', path: '/create', label: '创作 Agent' },
  { permission: 'canUseProductTools', path: '/product-tools', label: '产品工具' },
  { permission: 'canUseProductSuite', path: '/product-suite', label: '主图＋子图' },
  { permission: 'canUseGallery', path: '/gallery', label: '画廊' },
];

export function firstAllowedPath(permissions: UserPermissions | null): string {
  if (!permissions) return '/no-access';
  return USER_MODULES.find(module => permissions[module.permission])?.path || '/no-access';
}
