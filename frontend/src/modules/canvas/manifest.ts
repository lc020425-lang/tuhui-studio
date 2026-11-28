import { Layers } from 'lucide-react';
import type { FeatureManifest } from '../../core/modules/registry';

export const manifest: FeatureManifest = {
  id: 'canvas', path: '/canvas', title: '无限画布',
  access: { session: 'user', permission: 'canUseWorkspace' },
  layout: 'application',
  load: () => import('../../pages/InfiniteCanvasPage').then(module => ({ default: module.InfiniteCanvasPage })),
  nav: { icon: Layers, group: 'tools', order: 50, visibleWhen: 'canvas-enabled' },
};
