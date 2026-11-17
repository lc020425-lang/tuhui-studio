import { useCallback } from 'react';
import toast from 'react-hot-toast';

export const MAX_STUDIO_REFERENCE_BYTES = 5 * 1024 * 1024;
export const MAX_STUDIO_REFERENCE_COUNT = 10;
const ACCEPTED_REFERENCE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);

export interface UseReferenceImageRuntimeOptions {
  images: string[];
  maxCount?: number;
  maxBytes?: number;
  onChange: (nextImages: string[], nextMode?: 'txt2img' | 'img2img') => void;
}

function readBlobAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').replace(/^data:image\/jpg;/i, 'data:image/jpeg;'));
    reader.onerror = () => reject(new Error('读取参考图失败'));
    reader.readAsDataURL(file);
  });
}

/**
 * Shared reference image upload/paste/drop composable for Studio workspaces.
 */
export function useReferenceImageRuntime({
  images,
  maxCount = MAX_STUDIO_REFERENCE_COUNT,
  maxBytes = MAX_STUDIO_REFERENCE_BYTES,
  onChange,
}: UseReferenceImageRuntimeOptions) {
  const addFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (!files.length) return;
      const remaining = maxCount - images.length;
      if (remaining <= 0) {
        toast.error(`最多上传 ${maxCount} 张参考图`);
        return;
      }
      const accepted: string[] = [];
      for (const file of files.slice(0, remaining)) {
        const mime = file.type.toLowerCase();
        if (!ACCEPTED_REFERENCE_MIMES.has(mime)) {
          toast.error(`不支持的图片格式：${file.name || mime}`);
          continue;
        }
        if (file.size > maxBytes) {
          toast.error(`参考图不能超过 ${Math.round(maxBytes / (1024 * 1024))} MB`);
          continue;
        }
        try {
          accepted.push(await readBlobAsDataUrl(file));
        } catch (err) {
          toast.error(err instanceof Error ? err.message : '读取参考图失败');
        }
      }
      if (accepted.length > 0) {
        onChange([...images, ...accepted], 'img2img');
      }
    },
    [images, maxCount, maxBytes, onChange],
  );

  const removeAt = useCallback(
    (index: number) => {
      const next = images.filter((_, idx) => idx !== index);
      onChange(next, next.length === 0 ? 'txt2img' : undefined);
    },
    [images, onChange],
  );

  const clearAll = useCallback(() => {
    onChange([], 'txt2img');
  }, [onChange]);

  return {
    addFiles,
    removeAt,
    clearAll,
  };
}
