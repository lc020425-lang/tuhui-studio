import { Images } from 'lucide-react';
import type { FeatureManifest } from '../../core/modules/registry';

export const manifest: FeatureManifest = {
  id: 'gallery', path: '/gallery', title: '浏览画廊',
  access: { session: 'user', permission: 'canUseGallery' },
  layout: 'application',
  load: () => import('../../pages/GalleryPage').then(module => ({ default: module.GalleryPage })),
  nav: { icon: Images, group: 'utility', order: 60, mobileOrder: 50, personalLabel: '个人画廊' },
  defaultOrder: 20,
};
