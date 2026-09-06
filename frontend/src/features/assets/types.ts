/** Frontend wire contracts mirror backend/src/assets/types.ts; no server modules are bundled. */
export type AssetVisibility = 'private' | 'internal';
export type AssetMime = 'image/png' | 'image/jpeg' | 'image/webp';
export interface AssetVersionDTO {
  id: string; assetId: string; number: number; name: string; description: string;
  mime: AssetMime; width: number; height: number; bytes: number; checksum: string;
  createdById: string; createdAt: string; contentPath: string; previewPath: string;
}
export interface AssetDTO {
  id: string; name: string; description: string; visibility: AssetVisibility;
  ownerId: string; createdById: string; projectId: string | null; schemeId: string | null;
  createdAt: string; updatedAt: string; versions: AssetVersionDTO[];
}
export interface AssetListDTO { items: AssetDTO[]; page: number; pageSize: number; hasMore: boolean }
export interface AssetMetadata { name: string; description: string; visibility: AssetVisibility }
export interface AssetUploadMetadata extends AssetMetadata { projectId?: string }
export interface AssetQuery { page: number; pageSize: number; search?: string }
export interface AssetProject { id: string; sku: string; name: string }
export interface AssetProjectList { items: AssetProject[]; hasMore: boolean }
