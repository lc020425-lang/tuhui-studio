/** Canonical User principals only; isAdmin must come from verified server roles. */
export interface AssetActor { userId: string; tokenVersion?: number; isAdmin?: boolean }
export type AssetVisibility = 'private' | 'internal';
export type AssetMime = 'image/png' | 'image/jpeg' | 'image/webp';
export type AssetRole = 'product-subject' | 'product-detail' | 'scene-reference' | 'edit-source';
export interface AssetMetadataInput {
  name: string;
  description: string;
  visibility: AssetVisibility;
  projectId?: string;
  schemeId?: string;
}
export interface AssetUpdateInput { name?: string; description?: string; visibility?: AssetVisibility }
export interface AssetReferenceInput { assetVersionId: string; role: AssetRole; description: string; schemeId?: string }
export interface AssetUpload { bytes: Buffer; mime: string }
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
export interface AssetReferenceDTO {
  id: string; assetId: string; assetVersionId: string; role: AssetRole; description: string;
  schemeId: string | null; createdById: string; createdAt: string;
  snapshot: {
    name: string; description: string; ownerId: string; projectId: string | null; schemeId: string | null;
    mime: AssetMime; width: number; height: number; bytes: number; checksum: string;
  };
  contentPath: string; previewPath: string;
}
