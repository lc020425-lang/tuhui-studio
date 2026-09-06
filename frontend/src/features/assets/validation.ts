export const MAX_ASSET_BYTES = 5 * 1024 * 1024;
export function fileError(file: File | null): string | undefined {
  if (!file) return '请选择一张 PNG、JPEG 或 WebP 图片。';
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return '仅支持 PNG、JPEG 或 WebP 图片。';
  if (file.size === 0 || file.size > MAX_ASSET_BYTES) return '图片不能为空，且大小不能超过 5 MiB。';
}
export function textError(name: string, description: string, multipart = false): string | undefined {
  if (!name.trim() || name.length > 200) return '素材名称为必填，最多 200 个字符。';
  if (description.length > 4000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(name + description)) return '说明最多 4000 个字符，且不能包含控制字符。';
  if (multipart && new Blob([description]).size > 4000) return '上传说明超过 4000 字节，请缩短文字后重试。';
}
export function responseStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = error.response;
  return response && typeof response === 'object' && 'status' in response && typeof response.status === 'number' ? response.status : undefined;
}
export function assetError(error: unknown, mutation = false): string {
  switch (responseStatus(error)) {
    case 401: return '登录状态已失效，请重新登录后再试。';
    case 403: return '当前账号无权执行此操作，请检查素材权限。';
    case 404: return '素材不存在、已回收或当前账号不可访问。';
    case 410: return '素材已回收，当前内容不可访问。';
    case 409: return '素材仍被引用或存在并发冲突，操作未完成；请刷新核对后再试。';
    case 413: return '图片或说明过大，请检查 5 MiB 图片与说明长度限制。';
    case 400: case 415: return '文件或素材信息未通过校验，请检查格式、名称和可见范围。';
    default: return mutation ? '连接中断，操作结果尚未确认。请先关闭并刷新列表核对，避免重复提交。' : '素材加载失败或连接中断，请重试。';
  }
}
export function unavailable(error: unknown): boolean { return [401, 403, 404, 410].includes(responseStatus(error) || 0); }
export function bytesLabel(bytes: number): string { return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : `${Math.max(1, Math.round(bytes / 1024))} KiB`; }
