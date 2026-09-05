import { useState, useCallback, useRef, useEffect } from 'react';

interface UseImageUploadOptions {
  maxSizeBytes?: number;
  acceptTypes?: string[];
  onSuccess?: (dataUri: string) => void;
  onError?: (error: Error) => void;
}

export function useImageUpload({
  maxSizeBytes = 5 * 1024 * 1024,
  acceptTypes = ['image/png', 'image/jpeg', 'image/webp'],
  onSuccess,
  onError,
}: UseImageUploadOptions = {}) {
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<string>();
  const [dragging, setDragging] = useState(false);
  const dragCounterRef = useRef(0);

  const readFile = useCallback(async (file: File) => {
    if (!acceptTypes.includes(file.type)) {
      const error = new Error(`不支持的图片格式，仅支持 ${acceptTypes.join(', ')}`);
      onError?.(error);
      return;
    }

    if (file.size > maxSizeBytes) {
      const error = new Error(`图片不能超过 ${Math.round(maxSizeBytes / 1024 / 1024)}MB`);
      onError?.(error);
      return;
    }

    setUploading(true);
    try {
      const reader = new FileReader();
      const dataUri = await new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(new Error('图片读取失败'));
        reader.readAsDataURL(file);
      });

      setPreview(dataUri);
      onSuccess?.(dataUri);
    } catch (error) {
      onError?.(error as Error);
    } finally {
      setUploading(false);
    }
  }, [acceptTypes, maxSizeBytes, onSuccess, onError]);

  const handleDrop = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(false);
    dragCounterRef.current = 0;

    const file = event.dataTransfer.files?.[0];
    if (file) {
      readFile(file);
    }
  }, [readFile]);

  const handleDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
  }, []);

  const handleDragEnter = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    dragCounterRef.current++;
    if (event.dataTransfer.items && event.dataTransfer.items.length > 0) {
      setDragging(true);
    }
  }, []);

  const handleDragLeave = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.stopPropagation();
    dragCounterRef.current--;
    if (dragCounterRef.current === 0) {
      setDragging(false);
    }
  }, []);

  const handleFileInputChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      readFile(file);
    }
  }, [readFile]);

  const clearPreview = useCallback(() => {
    setPreview(undefined);
  }, []);

  // 清理函数
  useEffect(() => {
    return () => {
      dragCounterRef.current = 0;
    };
  }, []);

  return {
    uploading,
    preview,
    dragging,
    setPreview,
    clearPreview,
    readFile,
    handleDrop,
    handleDragOver,
    handleDragEnter,
    handleDragLeave,
    handleFileInputChange,
  };
}
