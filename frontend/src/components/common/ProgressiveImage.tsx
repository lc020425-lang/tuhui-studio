import { useEffect, useState, type ImgHTMLAttributes } from 'react';

/**
 * Shows the small server thumbnail at once and swaps in the full-size original once it
 * has downloaded, so a slow connection never leaves a finished result card empty.
 */
export function ProgressiveImage({ src, placeholder, onVisible, onDimensions, ...rest }: Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'onLoad'> & {
  src: string;
  placeholder?: string;
  /** Called whenever an image (thumbnail or original) finished loading; callers dedupe. */
  onVisible?: () => void;
  /** Called with natural pixel dimensions once the full-size original finishes loading. */
  onDimensions?: (width: number, height: number) => void;
}) {
  const [loadedSrc, setLoadedSrc] = useState('');
  const shown = !placeholder || placeholder === src || loadedSrc === src ? src : placeholder;
  useEffect(() => {
    if (!placeholder || placeholder === src) return undefined;
    let cancelled = false;
    const original = new Image();
    original.onload = () => {
      if (cancelled) return;
      setLoadedSrc(src);
      if (original.naturalWidth > 0 && original.naturalHeight > 0) {
        onDimensions?.(original.naturalWidth, original.naturalHeight);
      }
    };
    original.src = src;
    return () => {
      cancelled = true;
      original.onload = null;
    };
  }, [src, placeholder, onDimensions]);
  return (
    <img
      {...rest}
      src={shown}
      onLoad={event => {
        onVisible?.();
        if (shown === src) {
          const el = event.currentTarget;
          if (el.naturalWidth > 0 && el.naturalHeight > 0) {
            onDimensions?.(el.naturalWidth, el.naturalHeight);
          }
        }
      }}
    />
  );
}
