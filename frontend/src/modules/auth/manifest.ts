import type { FeatureManifest } from '../../core/modules/registry';

export const authPages: readonly FeatureManifest[] = [
  {
    id: 'login', path: '/login', title: '登录',
    access: { session: 'public' }, layout: 'standalone',
    load: () => import('../../pages/UserLoginPage').then(module => ({ default: module.UserLoginPage })),
  },
  {
    id: 'no-access', path: '/no-access', title: '访问受限', titleInShell: false,
    access: { session: 'user' }, layout: 'application',
    load: () => import('../../pages/NoAccessPage').then(module => ({ default: module.NoAccessPage })),
  },
];
