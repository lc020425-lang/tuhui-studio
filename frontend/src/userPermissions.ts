import type { UserPermissions } from './api';

type ModulePermission = Exclude<keyof UserPermissions, 'canUseSharedPresets'>;

const USER_MODULES: Array<{
  permission: ModulePermission;
  path: string;
  label: string;
}> = [
  { permission: 'canUseWorkspace', path: '/workspace', label: '商品出图' },
  { permission: 'canUseGallery', path: '/gallery', label: '公共画廊' },
];

export function firstAllowedPath(permissions: UserPermissions | null): string {
  if (!permissions) return '/no-access';
  return USER_MODULES.find(module => permissions[module.permission])?.path || '/image-compress';
}
