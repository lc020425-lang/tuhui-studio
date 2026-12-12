import { apiClient as api } from '../../core/http/client';

export interface GalleryStudy {
  prompt: string;
  negPrompt: string;
  provider: string;
  model: string;
  mode: string;
  quality: string;
  style: string;
  width: number;
  height: number;
  referenceUrl: string;
  referenceAvailable: boolean;
  referenceShared: boolean;
  retained: boolean;
}

export const getGalleryStudy = (id: string) => api.get<GalleryStudy>(`/gallery/${encodeURIComponent(id)}/study`).then(r => r.data);

export interface GalleryImage {
  id: string;
  masterAvailable?: boolean;
  prompt: string;
  style: string;
  tags?: string;
  width: number;
  height: number;
  imageUrl: string;
  thumbnailUrl: string;
  provider: string;
  model?: string;
  createdAt: string;
  lifecycle: string;
  kept: boolean;
  keptAt: string | null;
  galleryGroupId: string | null;
  ownerName?: string;
  isMine?: boolean;
  isFavorite: boolean;
}

export interface GalleryGroup {
  id: string;
  name: string;
  coverImageId: string;
  createdAt: string;
  updatedAt: string;
  imageCount: number;
  isMine?: boolean;
  cover: GalleryImage;
  images: GalleryImage[];
}

export interface GalleryFolder {
  ownerId: string | null;
  ownerName: string;
  imageCount: number;
  isMine: boolean;
}

export interface GalleryVideo {
  id: string;
  userId: string;
  prompt: string;
  provider: string;
  model: string;
  width: number;
  height: number;
  numFrames: number;
  frameRate: number;
  videoUrl: string;
  createdAt: string;
  ownerName: string;
  isMine: boolean;
}

export interface GalleryQuery {
  mediaType?: 'image' | 'video';
  ownerId?: string;
  limit?: number;
  search?: string;
  favorite?: boolean;
  mine?: boolean;
  cursor?: string;
  tag?: string;
  provider?: string;
  model?: string;
  prompt?: string;
  createdFrom?: string;
  createdTo?: string;
  lifecycle?: 'active' | 'discarded';
}

export const getGallery = (params?: GalleryQuery) =>
  api.get<{ items: GalleryImage[]; total: number; nextCursor: string | null }>('/gallery', { params }).then(r => r.data);

export const getGalleryVideos = (params?: GalleryQuery) =>
  api.get<{ items: GalleryVideo[]; total: number; nextCursor: string | null }>('/gallery/videos', { params }).then(r => r.data);

export const getMyAssets = (params?: GalleryQuery) =>
  api.get<{ items: GalleryImage[]; total: number; nextCursor: string | null }>('/gallery/assets', { params }).then(r => r.data);

export const getGalleryFolders = (params?: GalleryQuery) =>
  api.get<{ folders: GalleryFolder[]; total: number }>('/gallery/folders', { params }).then(r => r.data);

export const getGalleryGroups = (params?: GalleryQuery) =>
  api.get<GalleryGroup[]>('/gallery/groups', { params }).then(r => r.data);

export const createGalleryGroup = (data: { name?: string; imageIds: string[]; coverImageId?: string }) =>
  api.post<GalleryGroup>('/gallery/groups', data).then(r => r.data);

export const updateGalleryGroup = (id: string, data: { name?: string; coverImageId?: string }) =>
  api.patch<GalleryGroup>(`/gallery/groups/${id}`, data).then(r => r.data);

export const dissolveGalleryGroup = (id: string) =>
  api.delete(`/gallery/groups/${id}`).then(r => r.data as { success: true });

export const toggleFavorite = (id: string) =>
  api.patch(`/gallery/${id}/favorite`).then(r => r.data);
