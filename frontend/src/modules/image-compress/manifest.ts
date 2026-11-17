import { Minimize2 } from 'lucide-react';
import type { FeatureManifest } from '../../core/modules/registry';

export const manifest: FeatureManifest = {
  id: 'image-compress', path: '/image-compress', title: '图片压缩',
  access: { session: 'user' },
  layout: 'application',
  load: () => import('../../pages/ImageCompressPage').then(module => ({ default: module.ImageCompressPage })),
  nav: { icon: Minimize2, group: 'utility', order: 70 },
  defaultOrder: 30,
};
