import { useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Download, Minus, Plus, RotateCcw, X } from 'lucide-react';
import { OverlayPortal } from './OverlayPortal';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { usePreviewImageZoom } from '../../hooks/usePreviewImageZoom';
import { DIALOG_DURATION_SECONDS, EASE_OUT_STRONG } from '../../utils/motion';

interface ImageLightboxProps {
  src: string | null | undefined;
  alt?: string;
  /** Short context shown in the viewer bar, such as the prompt. */
  title?: string;
  label?: string;
  /** Shows a download action when set. */
  downloadName?: string;
  width?: number | null;
  height?: number | null;
  requestedWidth?: number | null;
  requestedHeight?: number | null;
  upscaled?: boolean;
  cropped?: boolean;
  onClose: () => void;
  /** Extra viewer-bar actions. */
  actions?: ReactNode;
  /** Optional detail panel beside the image (below it on narrow screens). */
  children?: ReactNode;
}

/** Shared full-screen image viewer: Ctrl/⌘ + wheel zoom, drag when zoomed, double-click reset, Esc or X to close. */
export function ImageLightbox({
  src,
  alt = '',
  title,
  label = '图片预览',
  downloadName,
  width,
  height,
  requestedWidth,
  requestedHeight,
  upscaled,
  cropped,
  onClose,
  actions,
  children,
}: ImageLightboxProps) {
  const open = Boolean(src);
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onClose);
  const { viewportRef, scale, position, dragging, resetZoom, zoomBy, minScale, maxScale, viewportHandlers } = usePreviewImageZoom(open);
  const zoomed = scale !== 1 || position.x !== 0 || position.y !== 0;
  const [naturalSize, setNaturalSize] = useState<{ src: string; width: number; height: number } | null>(null);
  const displayWidth = width || (src && naturalSize?.src === src ? naturalSize.width : undefined);
  const displayHeight = height || (src && naturalSize?.src === src ? naturalSize.height : undefined);
  const dimMeta = [
    displayWidth && displayHeight ? `${displayWidth}×${displayHeight}` : '',
    upscaled ? '超清' : '',
    cropped ? '比例裁剪' : '',
  ].filter(Boolean).join(' · ');
  const dimTitle = [
    displayWidth && displayHeight ? `实际像素 ${displayWidth}×${displayHeight}` : '',
    requestedWidth && requestedHeight && (requestedWidth !== displayWidth || requestedHeight !== displayHeight)
      ? `目标 ${requestedWidth}×${requestedHeight}`
      : '',
  ].filter(Boolean).join(' · ');

  return (
    <AnimatePresence>
      {src && (
        <OverlayPortal>
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={label}
            tabIndex={-1}
            className="lightbox"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: DIALOG_DURATION_SECONDS, ease: EASE_OUT_STRONG }}
          >
            <div className="lightbox-bar">
              <button type="button" className="lightbox-btn lightbox-close order-last" onClick={onClose} aria-label="关闭预览" title="关闭（Esc）">
                <X size={20} />
              </button>
              <span className="lightbox-title" title={title}>{title}</span>
              {dimMeta && <span className="lightbox-dims tabular" title={dimTitle || dimMeta}>{dimMeta}</span>}
              <button type="button" className="lightbox-btn" onClick={() => zoomBy(-1)} disabled={scale <= minScale} aria-label="缩小" title="缩小">
                <Minus size={17} />
              </button>
              <span className="lightbox-zoom" aria-live="polite">{Math.round(scale * 100)}%</span>
              <button type="button" className="lightbox-btn" onClick={() => zoomBy(1)} disabled={scale >= maxScale} aria-label="放大" title="放大">
                <Plus size={17} />
              </button>
              <button type="button" className="lightbox-btn" onClick={resetZoom} disabled={!zoomed} aria-label="还原缩放" title="还原">
                <RotateCcw size={16} />
              </button>
              {downloadName && (
                <a className="lightbox-btn" href={src} download={downloadName} aria-label="下载图片" title="下载">
                  <Download size={17} />
                </a>
              )}
              {actions}
            </div>
            <div className="lightbox-main">
              <div
                ref={viewportRef}
                className={'lightbox-stage' + (scale > 1 ? ' is-zoomed' : '') + (dragging ? ' is-dragging' : '')}
                onDoubleClick={resetZoom}
                onClick={event => { if (event.target === event.currentTarget && scale <= 1) onClose(); }}
                {...viewportHandlers}
              >
                <img
                  src={src}
                  alt={alt}
                  draggable={false}
                  onLoad={event => {
                    const img = event.currentTarget;
                    if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                      setNaturalSize({ src, width: img.naturalWidth, height: img.naturalHeight });
                    }
                  }}
                  style={{ transform: `translate3d(${position.x}px, ${position.y}px, 0) scale(${scale})` }}
                />
                <span className="lightbox-hint">Ctrl/⌘ + 滚轮缩放 · 放大后拖动查看 · 双击还原</span>
              </div>
              {children && <aside className="lightbox-aside">{children}</aside>}
            </div>
          </motion.div>
        </OverlayPortal>
      )}
    </AnimatePresence>
  );
}
