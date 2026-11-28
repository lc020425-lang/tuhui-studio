import { LayoutGrid } from 'lucide-react';
import type { FeatureManifest } from '../../core/modules/registry';

export const manifest: FeatureManifest = {
  id: 'workspace', path: '/workspace', title: 'GPT 电商工坊',
  access: { session: 'user', permission: 'canUseWorkspace' },
  layout: 'application',
  load: () => import('../../pages/WorkspacePage').then(module => ({ default: module.WorkspacePage })),
  nav: { icon: LayoutGrid, group: 'core', order: 10, mobileOrder: 10 },
  defaultOrder: 10,
};
