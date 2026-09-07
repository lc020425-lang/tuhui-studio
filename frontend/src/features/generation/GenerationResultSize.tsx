export interface GeneratedImageSize {
  requestedWidth: number;
  requestedHeight: number;
  actualWidth: number;
  actualHeight: number;
  matchesRequest: boolean;
}

// Display-only sanity bound for server metadata, not a generation request limit.
const MAX_IMAGE_DIMENSION = 32_768;
function isDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_IMAGE_DIMENSION;
}

/** Project only measured numeric metadata; never infer it from request parameters. */
export function projectGeneratedImageSize(value: unknown): GeneratedImageSize | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { requestedWidth, requestedHeight, actualWidth, actualHeight } = value as Record<string, unknown>;
  if (!isDimension(requestedWidth) || !isDimension(requestedHeight)
    || !isDimension(actualWidth) || !isDimension(actualHeight)) return null;

  return {
    requestedWidth, requestedHeight, actualWidth, actualHeight,
    matchesRequest: requestedWidth === actualWidth && requestedHeight === actualHeight,
  };
}

export function GenerationResultSize({ imageSize }: { imageSize?: unknown }) {
  // Revalidate persisted results too, including old or inconsistent match flags.
  const size = projectGeneratedImageSize(imageSize);
  if (!size) return null;

  return (
    <div role="note" aria-label="图片尺寸" className="space-y-1 border-t border-[var(--theme-border)] px-3 py-2 text-[11px] text-[var(--theme-text-subtle)]">
      <div className="flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
        <span>请求尺寸：{size.requestedWidth} × {size.requestedHeight} px</span>
        <span>实际尺寸：{size.actualWidth} × {size.actualHeight} px</span>
      </div>
      {!size.matchesRequest && (
        <p role="status" className="text-[var(--status-warning)]">实际尺寸与请求不一致，图片已生成，可正常保存或下载。</p>
      )}
    </div>
  );
}
