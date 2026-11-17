import type { FeatureManifest } from '../../core/modules/registry';

export const adminPages: readonly FeatureManifest[] = [
  {
    id: 'admin-dashboard', path: '/admin/dashboard', title: '管理员后台',
    access: { session: 'admin' }, layout: 'admin',
    load: () => import('../../pages/AdminDashboard').then(module => ({ default: module.AdminDashboard })),
  },
  {
    id: 'platform-admin', path: '/platform-admin', title: '平台管理',
    access: { session: 'user-and-admin' }, layout: 'application',
    load: () => import('../../pages/PlatformAdminPage').then(module => ({ default: module.PlatformAdminPage })),
  },
];
