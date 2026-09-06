import { api } from '../../api';
import type { AssetDTO, AssetListDTO, AssetMetadata, AssetProjectList, AssetQuery, AssetUploadMetadata, AssetVersionDTO } from './types';

function encodedId(id: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new Error('素材或版本标识无效，请刷新列表。');
  return encodeURIComponent(id);
}
const assetPath = (id: string) => `/assets/${encodedId(id)}`;
export async function listAssets(query: AssetQuery, signal: AbortSignal): Promise<AssetListDTO> {
  return (await api.get<AssetListDTO>('/assets', { params: { ...query, search: query.search?.trim() || undefined }, signal })).data;
}
export async function getAsset(id: string, signal: AbortSignal): Promise<AssetDTO> {
  return (await api.get<AssetDTO>(assetPath(id), { signal })).data;
}
export async function listAssetProjects(page: number, signal: AbortSignal): Promise<AssetProjectList> {
  return (await api.get<AssetProjectList>('/projects', { params: { page, pageSize: 100 }, signal })).data;
}
export async function uploadAsset(metadata: AssetUploadMetadata, file: File, signal: AbortSignal): Promise<AssetDTO> {
  const form = new FormData();
  form.append('name', metadata.name); form.append('description', metadata.description); form.append('visibility', metadata.visibility);
  if (metadata.projectId) form.append('projectId', metadata.projectId);
  form.append('file', file);
  // Do not set Content-Type manually: the browser supplies the multipart boundary.
  return (await api.post<AssetDTO>('/assets', form, { signal })).data;
}
export async function updateAsset(id: string, metadata: AssetMetadata, signal: AbortSignal): Promise<AssetDTO> {
  return (await api.patch<AssetDTO>(assetPath(id), metadata, { signal })).data;
}
export async function appendAssetVersion(id: string, file: File, signal: AbortSignal): Promise<AssetDTO> {
  const form = new FormData(); form.append('file', file);
  return (await api.post<AssetDTO>(`${assetPath(id)}/versions`, form, { signal })).data;
}
export async function recycleAsset(id: string, signal: AbortSignal): Promise<void> {
  await api.delete(assetPath(id), { signal });
}
export async function getAssetBlob(version: AssetVersionDTO, kind: 'preview' | 'content', signal: AbortSignal): Promise<Blob> {
  const path = `${assetPath(version.assetId)}/versions/${encodedId(version.id)}/${kind}`;
  if ((kind === 'preview' ? version.previewPath : version.contentPath) !== `/api${path}`) throw new Error('素材内容路径不匹配，请刷新列表。');
  // DTOs use /api/assets/...; api.baseURL already contains /api. Never send credentials to a DTO-supplied host.
  const { data } = await api.get<Blob>(path, { responseType: 'blob', signal });
  if (!(data instanceof Blob) || !['image/png', 'image/jpeg', 'image/webp'].includes(data.type.split(';')[0])) throw new Error('服务器未返回有效图片，请重新登录或重试。');
  return data;
}
