import { useEffect, useState, type ImgHTMLAttributes } from 'react';

/**
 * Shows the small server thumbnail at once and swaps in the full-size original once it
 * has downloaded, so a slow connection never leaves a finished result card empty.
 */
export function ProgressiveImage({ src, placeholder, onVisible, ...rest }: Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'onLoad'> & {
  src: string;
  placeholder?: string;
  /** Called whenever an image (thumbnail or original) finished loading; callers dedupe. */
  onVisible?: () => void;
}) {
  const [loadedSrc, setLoadedSrc] = useState('');
  const shown = !placeholder || placeholder === src || loadedSrc === src ? src : placeholder;
  useEffect(() => {
    if (!placeholder || placeholder === src) return undefined;
    let cancelled = false;
    const original = new Image();
    original.onload = () => { if (!cancelled) setLoadedSrc(src); };
    original.src = src;
    return () => {
      cancelled = true;
      original.onload = null;
    };
  }, [src, placeholder]);
  return <img {...rest} src={shown} onLoad={onVisible} />;
}
