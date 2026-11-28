import { Sparkles } from 'lucide-react';
import type { FeatureManifest } from '../../core/modules/registry';

export const manifest: FeatureManifest = {
  id: 'model-design',
  path: '/model-design',
  title: '模特设计',
  access: { session: 'user', permission: 'canUseWorkspace' },
  layout: 'application',
  load: () => import('../../pages/ModelDesignPage').then(module => ({ default: module.ModelDesignPage })),
  nav: { icon: Sparkles, group: 'tools', order: 15 },
};
