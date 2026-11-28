import { Brush } from 'lucide-react';
import type { FeatureManifest } from '../../core/modules/registry';

export const manifest: FeatureManifest = {
  id: 'mask', path: '/mask-edit', title: '蒙版改图',
  access: { session: 'user', permission: 'canUseWorkspace' },
  layout: 'application',
  load: () => import('../../pages/MaskEditPage').then(module => ({ default: module.MaskEditPage })),
  nav: { icon: Brush, group: 'tools', order: 30, mobileOrder: 30 },
};
