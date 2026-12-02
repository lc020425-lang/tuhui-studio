import { useCallback, useEffect, useRef, useState } from 'react';
import { Columns2, Download, MoveHorizontal, SlidersHorizontal, X } from 'lucide-react';
import { OverlayPortal } from './OverlayPortal';
import { useDialogFocus } from '../../hooks/useDialogFocus';

export interface ImageCompareModalProps {
  open: boolean;
  beforeUrl: string;
  afterUrl: string;
  beforeLabel?: string;
  afterLabel?: string;
  title?: string;
  subtitle?: string;
  onClose: () => void;
  onDownloadAfter?: () => void;
}

/**
 * Interactive image comparison modal adapted from chatgpt2api's
 * `StudioImageCompareModal`. Supports both interactive split-slider comparison
 * (`slider`, 0-100% draggable divider + keyboard arrow keys) and side-by-side
 * inspection (`side-by-side`).
 */
export function ImageCompareModal({
  open,
  beforeUrl,
  afterUrl,
  beforeLabel = '原图',
  afterLabel = '新图',
  title = '图片对比',
  subtitle,
  onClose,
  onDownloadAfter,
}: ImageCompareModalProps) {
  const [mode, setMode] = useState<'slider' | 'side-by-side'>('slider');
  const [position, setPosition] = useState(50);
  const [dragging, setDragging] = useState(false);
  const [beforeDims, setBeforeDims] = useState<{ src: string; w: number; h: number } | null>(null);
  const [afterDims, setAfterDims] = useState<{ src: string; w: number; h: number } | null>(null);
  const resetKey = open ? `${beforeUrl}|${afterUrl}` : '';
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onClose);

  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    if (open) {
      setPosition(50);
      setMode('slider');
      setDragging(false);
    }
  }

  const activeBefore = beforeDims?.src === beforeUrl ? beforeDims : null;
  const activeAfter = afterDims?.src === afterUrl ? afterDims : null;
  const ratioMismatch = Boolean(
    activeBefore && activeAfter
    && Math.abs(Math.log((activeBefore.w / activeBefore.h) / (activeAfter.w / activeAfter.h))) > 0.05,
  );

  const updateFromClientX = useCallback((clientX: number) => {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = ((clientX - rect.left) / rect.width) * 100;
    setPosition(Math.min(100, Math.max(0, Math.round(ratio))));
  }, []);

  useEffect(() => {
    if (!dragging) return undefined;
    const onMouseMove = (event: MouseEvent) => updateFromClientX(event.clientX);
    const onTouchMove = (event: TouchEvent) => {
      if (event.touches[0]) updateFromClientX(event.touches[0].clientX);
    };
    const onStop = () => setDragging(false);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('touchmove', onTouchMove, { passive: true });
    window.addEventListener('mouseup', onStop);
    window.addEventListener('touchend', onStop);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('mouseup', onStop);
      window.removeEventListener('touchend', onStop);
    };
  }, [dragging, updateFromClientX]);

  if (!open || !beforeUrl || !afterUrl) return null;

  return (
    <OverlayPortal>
      <div
        className="fixed inset-0 z-[120] flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-6"
        onMouseDown={event => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          tabIndex={-1}
          className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border bg-[var(--theme-panel)] shadow-2xl outline-none"
          style={{ borderColor: 'var(--theme-border)' }}
        >
          <header
            className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 sm:px-5"
            style={{ borderColor: 'var(--theme-border)' }}
          >
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold" style={{ color: 'var(--theme-text)' }}>
                {title}
              </h2>
              {subtitle && (
                <p className="mt-0.5 truncate text-xs" style={{ color: 'var(--theme-text-subtle)' }}>
                  {subtitle}
                </p>
              )}
            </div>

            <div className="flex items-center gap-2">
              <div
                role="group"
                aria-label="对比模式"
                className="inline-flex rounded-lg border p-0.5"
                style={{ borderColor: 'var(--theme-border)', background: 'var(--theme-panel-muted)' }}
              >
                <button
                  type="button"
                  onClick={() => setMode('slider')}
                  className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    mode === 'slider' ? 'bg-[var(--theme-primary)] text-white' : 'text-[var(--theme-text-muted)]'
                  }`}
                >
                  <SlidersHorizontal size={13} />
                  滑杆对比
                </button>
                <button
                  type="button"
                  onClick={() => setMode('side-by-side')}
                  className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    mode === 'side-by-side' ? 'bg-[var(--theme-primary)] text-white' : 'text-[var(--theme-text-muted)]'
                  }`}
                >
                  <Columns2 size={13} />
                  并排对比
                </button>
              </div>

              {onDownloadAfter && (
                <button
                  type="button"
                  onClick={onDownloadAfter}
                  className="btn-ghost flex h-8 items-center gap-1.5 px-2.5 text-xs"
                  title="下载新图"
                >
                  <Download size={13} />
                  下载新图
                </button>
              )}

              <button
                type="button"
                onClick={onClose}
                className="app-icon-button h-8 w-8 rounded-lg"
                aria-label="关闭图片对比"
              >
                <X size={16} />
              </button>
            </div>
          </header>

          <div className="flex-1 overflow-auto p-4 sm:p-5" style={{ background: 'var(--theme-bg)' }}>
            {mode === 'slider' ? (
              <div className="flex flex-col items-center gap-3">
                <div
                  ref={stageRef}
                  className="relative flex max-h-[72vh] w-full max-w-4xl select-none items-center justify-center overflow-hidden rounded-lg border bg-black/20"
                  style={{ borderColor: 'var(--theme-border)' }}
                  onMouseDown={event => {
                    updateFromClientX(event.clientX);
                    setDragging(true);
                  }}
                  onTouchStart={event => {
                    if (event.touches[0]) {
                      updateFromClientX(event.touches[0].clientX);
                      setDragging(true);
                    }
                  }}
                >
                  <img
                    src={afterUrl}
                    alt={afterLabel}
                    draggable={false}
                    onLoad={event => {
                      const img = event.currentTarget;
                      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                        setAfterDims({ src: afterUrl, w: img.naturalWidth, h: img.naturalHeight });
                      }
                    }}
                    className="block max-h-[70vh] w-full object-contain"
                  />

                  <div
                    className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden"
                    style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}
                  >
                    <img
                      src={beforeUrl}
                      alt={beforeLabel}
                      draggable={false}
                      onLoad={event => {
                        const img = event.currentTarget;
                        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                          setBeforeDims({ src: beforeUrl, w: img.naturalWidth, h: img.naturalHeight });
                        }
                      }}
                      className="block h-full w-full max-h-[70vh] object-contain"
                    />
                  </div>

                  <span className="pointer-events-none absolute left-3 top-3 rounded bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white">
                    {beforeLabel}{activeBefore ? ` · ${activeBefore.w}×${activeBefore.h}` : ''}
                  </span>
                  <span className="pointer-events-none absolute right-3 top-3 rounded bg-black/65 px-2 py-0.5 text-[11px] font-medium text-white">
                    {afterLabel}{activeAfter ? ` · ${activeAfter.w}×${activeAfter.h}` : ''}
                  </span>

                  <div
                    role="slider"
                    tabIndex={0}
                    aria-label="对比位置"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={position}
                    onKeyDown={event => {
                      if (event.key === 'ArrowLeft') {
                        event.preventDefault();
                        setPosition(current => Math.max(0, current - 5));
                      } else if (event.key === 'ArrowRight') {
                        event.preventDefault();
                        setPosition(current => Math.min(100, current + 5));
                      }
                    }}
                    className="absolute bottom-0 top-0 z-10 w-0.5 cursor-ew-resize bg-white shadow-[0_0_8px_rgba(0,0,0,0.65)] outline-none"
                    style={{ left: `${position}%` }}
                  >
                    <div className="absolute left-1/2 top-1/2 flex h-8 w-8 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-black/15 bg-white text-neutral-800 shadow-lg">
                      <MoveHorizontal size={14} />
                    </div>
                  </div>
                </div>

                <div className="flex w-full max-w-md items-center gap-3 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
                  <span>{beforeLabel}</span>
                  <input
                    type="range"
                    aria-label="对比分割百分比"
                    min={0}
                    max={100}
                    value={position}
                    onChange={event => setPosition(Number(event.target.value))}
                    className="h-1.5 flex-1 cursor-pointer accent-[var(--theme-primary)]"
                  />
                  <span>{afterLabel} ({position}%)</span>
                </div>
                {ratioMismatch && (
                  <p className="text-[11px]" style={{ color: 'var(--theme-text-subtle)' }}>
                    原图与新图比例不同，已自动居中对齐；可切换「并排对比」完整查看构图差异。
                  </p>
                )}
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <div
                  className="flex flex-col overflow-hidden rounded-lg border bg-[var(--theme-panel-strong)]"
                  style={{ borderColor: 'var(--theme-border)' }}
                >
                  <div className="border-b px-3 py-2 text-xs font-medium" style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-muted)' }}>
                    {beforeLabel}
                  </div>
                  <div className="flex min-h-64 flex-1 items-center justify-center p-2">
                    <img src={beforeUrl} alt={beforeLabel} className="max-h-[64vh] w-full object-contain" />
                  </div>
                </div>

                <div
                  className="flex flex-col overflow-hidden rounded-lg border bg-[var(--theme-panel-strong)]"
                  style={{ borderColor: 'var(--theme-border)' }}
                >
                  <div className="border-b px-3 py-2 text-xs font-medium" style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-muted)' }}>
                    {afterLabel}
                  </div>
                  <div className="flex min-h-64 flex-1 items-center justify-center p-2">
                    <img src={afterUrl} alt={afterLabel} className="max-h-[64vh] w-full object-contain" />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </OverlayPortal>
  );
}
