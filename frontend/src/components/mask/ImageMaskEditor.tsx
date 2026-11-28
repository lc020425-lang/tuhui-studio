import { useCallback, useEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Brush, Contrast, Eraser, Eye, EyeOff, ImagePlus, LoaderCircle, Redo2, RotateCcw, SquareDashed, Undo2, WandSparkles, X, ZoomIn, ZoomOut } from "lucide-react";

import { useImageEditorViewport } from "./useImageEditorViewport";

export type CanvasImageMaskEditPayload = {
    prompt: string;
    maskDataUrl: string;
    /** Transparent painted pixels are editable; all other pixels are opaque. */
    inpaintMaskDataUrl: string;
    width: number;
    height: number;
    generate: boolean;
};

type DrawMode = "paint" | "erase" | "rect" | "invert";
type Point = { x: number; y: number };
type MaskStroke = { mode: DrawMode; size: number; points: Point[] };
type BrushPreview = { x: number; y: number; size: number; adjusting: boolean };

const defaultBrushSize = 100;
const maskOverlayColor = "#2563eb";
const maskOverlayAlpha = 0.4;

type ImageMaskEditorProps = {
    dataUrl: string;
    initialPrompt?: string;
    active?: boolean;
    busy?: boolean;
    generateDisabled?: boolean;
    allowExport?: boolean;
    controls?: ReactNode;
    emptyState?: ReactNode;
    onConfirm: (payload: CanvasImageMaskEditPayload) => void;
};

export function CanvasNodeMaskEditDialog({ dataUrl, open, onClose, onConfirm }: { dataUrl: string; open: boolean; onClose: () => void; onConfirm: (payload: CanvasImageMaskEditPayload) => void }) {
    if (!open || !dataUrl) return null;
    return createPortal(
        <div className="dialog-overlay" role="presentation" onClick={onClose}>
            <div
                role="dialog"
                aria-modal="true"
                aria-label="蒙版改图"
                className="dialog relative w-full max-w-[980px]"
                onClick={(event) => event.stopPropagation()}
            >
                <button type="button" className="icon-btn absolute right-3 top-3 z-10" aria-label="关闭" onClick={onClose}>
                    <X size={18} />
                </button>
                <div className="dialog-body">
                    <ImageMaskEditor dataUrl={dataUrl} active={open} onConfirm={onConfirm} />
                </div>
            </div>
        </div>,
        document.body,
    );
}

/** Shared by the canvas dialog and the standalone 蒙版改图 workspace. */
export function ImageMaskEditor({ dataUrl, initialPrompt = '', active: open = true, busy = false, generateDisabled = false, allowExport = true, controls, emptyState, onConfirm }: ImageMaskEditorProps) {
    const maskCanvasRef = useRef<HTMLCanvasElement>(null);
    const previewCanvasRef = useRef<HTMLCanvasElement>(null);
    const imageRef = useRef<HTMLImageElement>(null);
    const drawingRef = useRef<{ active: boolean; stroke: MaskStroke | null }>({ active: false, stroke: null });
    const brushAdjustRef = useRef<{ active: boolean; pointerId: number; startX: number; startSize: number; previewX: number; previewY: number } | null>(null);
    const historyRef = useRef<MaskStroke[]>([]);
    const redoRef = useRef<MaskStroke[]>([]);
    const [image, setImage] = useState<{ width: number; height: number } | null>(null);
    const [prompt, setPrompt] = useState("");
    const [brushSize, setBrushSize] = useState(defaultBrushSize);
    const [featherPx, setFeatherPx] = useState(0);
    const [maskVisible, setMaskVisible] = useState(true);
    const [mode, setMode] = useState<"paint" | "erase" | "rect">("paint");
    const [error, setError] = useState("");
    const [historySize, setHistorySize] = useState(0);
    const [redoSize, setRedoSize] = useState(0);
    const [brushPreview, setBrushPreview] = useState<BrushPreview | null>(null);
    const {
        viewportRef,
        stageRef,
        zoom,
        isPanning,
        spacePressed,
        scrollClassName,
        panHandlers,
        canZoomIn,
        canZoomOut,
        imageScale,
        zoomIn,
        zoomOut,
        resetZoom,
        contentStyle,
        stageStyle,
        mediaStyle,
    } = useImageEditorViewport(image, open && Boolean(image));
    const resetKey = open ? `${dataUrl}|${initialPrompt}` : '';
    const [prevResetKey, setPrevResetKey] = useState(resetKey);

    if (resetKey !== prevResetKey) {
        setPrevResetKey(resetKey);
        if (open) {
            setPrompt(initialPrompt);
            setBrushSize(defaultBrushSize);
            setFeatherPx(0);
            setMaskVisible(true);
            setMode("paint");
            setError("");
            setHistorySize(0);
            setRedoSize(0);
            setBrushPreview(null);
            setImage(null);
        }
    }

    useEffect(() => {
        if (!open) return;
        historyRef.current = [];
        redoRef.current = [];
        brushAdjustRef.current = null;
        drawingRef.current = { active: false, stroke: null };
        if (!dataUrl) return;
        let cancelled = false;
        const source = new Image();
        source.onload = () => { if (!cancelled) setImage({ width: source.naturalWidth, height: source.naturalHeight }); };
        source.onerror = () => { if (!cancelled) setError('图片读取失败，请重新上传'); };
        source.src = dataUrl;
        return () => { cancelled = true; source.onload = null; source.onerror = null; };
    }, [dataUrl, initialPrompt, open]);

    useEffect(() => {
        clearCanvas(maskCanvasRef.current);
        clearCanvas(previewCanvasRef.current);
    }, [image]);

    const draw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        const point = readCanvasPoint(event.currentTarget, event.clientX, event.clientY);
        const maskCanvas = maskCanvasRef.current;
        const context = maskCanvas?.getContext("2d", { willReadFrequently: true });
        const previewContext = previewCanvasRef.current?.getContext("2d");
        const stroke = drawingRef.current.stroke;
        if (!maskCanvas || !context || !previewContext || !stroke) return;
        if (stroke.mode === "rect") {
            if (stroke.points.length === 0) {
                stroke.points.push(point, point);
            } else {
                stroke.points[1] = point;
            }
            replayMask([...historyRef.current, stroke], maskCanvasRef.current, previewCanvasRef.current);
            setError("");
            return;
        }
        configureStrokeContext(context, stroke);
        configurePreviewStrokeContext(previewContext, stroke);
        const last = stroke.points.at(-1);
        drawMaskStroke(context, last || point, point, stroke.size);
        drawMaskStroke(previewContext, last || point, point, stroke.size);
        stroke.points.push(point);
        if (stroke.mode === "paint") {
            setError("");
        }
    };

    const updateBrushPreview = (event: ReactPointerEvent<HTMLCanvasElement>, size = brushSize, adjusting = false) => {
        setBrushPreview({
            x: event.clientX,
            y: event.clientY,
            size,
            adjusting,
        });
    };

    const startDraw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        if (busy || !image) return;
        if ((event.button === 0 || event.button === 2) && event.altKey) {
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.setPointerCapture(event.pointerId);
            brushAdjustRef.current = {
                active: true,
                pointerId: event.pointerId,
                startX: event.clientX,
                startSize: brushSize,
                previewX: event.clientX,
                previewY: event.clientY,
            };
            updateBrushPreview(event, brushSize, true);
            return;
        }
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        updateBrushPreview(event);
        drawingRef.current = { active: true, stroke: { mode, size: brushSize, points: [] } };
        draw(event);
    };

    const moveDraw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        const brushAdjust = brushAdjustRef.current;
        if (brushAdjust?.active && event.pointerId === brushAdjust.pointerId) {
            event.preventDefault();
            event.stopPropagation();
            const nextSize = clampBrushSize(brushAdjust.startSize + event.clientX - brushAdjust.startX);
            setBrushSize(nextSize);
            setBrushPreview({
                x: brushAdjust.previewX,
                y: brushAdjust.previewY,
                size: nextSize,
                adjusting: true,
            });
            return;
        }
        updateBrushPreview(event);
        if (!drawingRef.current.active) return;
        event.preventDefault();
        draw(event);
    };

    const stopDraw = (event: ReactPointerEvent<HTMLCanvasElement>) => {
        const brushAdjust = brushAdjustRef.current;
        if (brushAdjust?.active && event.pointerId === brushAdjust.pointerId) {
            brushAdjustRef.current = null;
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
            updateBrushPreview(event, brushSize);
            return;
        }
        const stroke = drawingRef.current.stroke;
        drawingRef.current = { active: false, stroke: null };
        if (stroke?.points.length) {
            historyRef.current.push(stroke);
            setHistorySize(historyRef.current.length);
            redoRef.current = [];
            setRedoSize(0);
        }
    };

    const undoMask = useCallback(() => {
        if (drawingRef.current.active || !historyRef.current.length) return;
        const stroke = historyRef.current.pop();
        if (stroke) redoRef.current.push(stroke);
        setHistorySize(historyRef.current.length);
        setRedoSize(redoRef.current.length);
        replayMask(historyRef.current, maskCanvasRef.current, previewCanvasRef.current);
        setError("");
    }, []);

    const redoMask = useCallback(() => {
        if (drawingRef.current.active || !redoRef.current.length) return;
        const stroke = redoRef.current.pop();
        if (stroke) historyRef.current.push(stroke);
        setHistorySize(historyRef.current.length);
        setRedoSize(redoRef.current.length);
        replayMask(historyRef.current, maskCanvasRef.current, previewCanvasRef.current);
        setError("");
    }, []);

    const resetMask = () => {
        historyRef.current = [];
        redoRef.current = [];
        setHistorySize(0);
        setRedoSize(0);
        clearCanvas(maskCanvasRef.current);
        clearCanvas(previewCanvasRef.current);
        setError("");
    };

    const invertMask = () => {
        if (busy || !image || drawingRef.current.active) return;
        const stroke: MaskStroke = { mode: "invert", size: 0, points: [{ x: 0, y: 0 }] };
        historyRef.current.push(stroke);
        setHistorySize(historyRef.current.length);
        redoRef.current = [];
        setRedoSize(0);
        replayMask(historyRef.current, maskCanvasRef.current, previewCanvasRef.current);
        setError("");
    };

    useEffect(() => {
        if (!open) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (busy || !image) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("input,textarea,[contenteditable='true']")) return;
            const key = event.key.toLowerCase();
            const modifier = (event.metaKey || event.ctrlKey) && !event.altKey;
            const isUndo = modifier && !event.shiftKey && key === "z";
            const isRedo = modifier && ((event.shiftKey && key === "z") || (!event.shiftKey && key === "y"));
            if (!isUndo && !isRedo) return;
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation();
            if (isRedo) redoMask();
            else undoMask();
        };
        window.addEventListener("keydown", handleKeyDown, true);
        return () => window.removeEventListener("keydown", handleKeyDown, true);
    }, [open, busy, image, redoMask, undoMask]);

    const submit = (generate: boolean) => {
        if (busy || (generate && generateDisabled)) return;
        const nextPrompt = prompt.trim();
        const canvas = maskCanvasRef.current;
        const element = imageRef.current;
        if (!nextPrompt) return setError("请输入修改要求");
        if (!canvas || !element) return;
        if (!canvasHasPaint(canvas)) return setError("请先涂抹局部区域");
        onConfirm({ prompt: nextPrompt, maskDataUrl: buildMaskOverlay(element, canvas), inpaintMaskDataUrl: buildInpaintMask(canvas, featherPx), width: canvas.width, height: canvas.height, generate });
    };

    return (
            <div className="mask-editor-grid grid gap-5 lg:grid-cols-[minmax(360px,1fr)_320px]" data-canvas-no-zoom>
                <div
                    ref={viewportRef}
                    {...panHandlers}
                    className={`mask-editor-viewport relative h-[min(68vh,720px)] min-h-[360px] rounded-xl border border-black/10 bg-transparent dark:border-white/10 ${scrollClassName} ${isPanning ? "cursor-grabbing" : spacePressed ? "cursor-grab" : ""}`}
                >
                    {!dataUrl && emptyState}
                    <div className="relative" style={contentStyle}>
                        <div ref={stageRef} className="absolute isolate overflow-hidden rounded-lg bg-transparent select-none [backface-visibility:hidden] [contain:layout_paint] [transform:translateZ(0)]" style={stageStyle}>
                            {image ? (
                                <>
                                    <canvas ref={maskCanvasRef} width={image.width} height={image.height} className="hidden" />
                                    <div className="absolute left-0 top-0 [backface-visibility:hidden]" style={mediaStyle}>
                                        <img ref={imageRef} src={dataUrl} alt="" className="absolute inset-0 block h-full w-full bg-transparent object-contain" draggable={false} />
                                        <canvas
                                            ref={previewCanvasRef}
                                            width={image.width}
                                            height={image.height}
                                            aria-label="蒙版绘制区域"
                                            className={`absolute inset-0 h-full w-full touch-none ${mode === "rect" ? "cursor-crosshair" : "cursor-none"}`}
                                            style={{ opacity: maskVisible ? maskOverlayAlpha : 0 }}
                                            onPointerDown={startDraw}
                                            onPointerMove={moveDraw}
                                            onPointerUp={stopDraw}
                                            onPointerCancel={stopDraw}
                                            onPointerEnter={(event) => updateBrushPreview(event)}
                                            onPointerLeave={() => {
                                                if (!drawingRef.current.active && !brushAdjustRef.current?.active) setBrushPreview(null);
                                            }}
                                            onContextMenu={(event) => event.preventDefault()}
                                        />
                                    </div>
                                </>
                            ) : null}
                        </div>
                    </div>
                </div>
                {brushPreview
                    ? createPortal(
                          <div
                              className={`pointer-events-none fixed z-[1100] rounded-full border-2 ${brushPreview.adjusting ? "border-[#fbbf24] bg-black/10" : "border-white/90 bg-black/5"} shadow-[0_0_0_1px_rgba(0,0,0,.8)]`}
                              style={{ left: brushPreview.x, top: brushPreview.y, width: Math.max(4, brushPreview.size * imageScale), aspectRatio: 1, transform: "translate(-50%, -50%)" }}
                          >
                              {brushPreview.adjusting ? <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded bg-black/75 px-1.5 py-0.5 text-xs font-semibold text-white">{brushSize}px</span> : null}
                          </div>,
                          document.body,
                      )
                    : null}

                <div className="mask-editor-controls flex min-h-[360px] flex-col gap-3.5">
                    <div>
                        <div className="flex items-baseline justify-between gap-2">
                            <h2 className="text-lg font-semibold">{"局部遮罩编辑"}</h2>
                            <span className="font-mono text-xs opacity-65">{image ? `${image.width} x ${image.height}px` : dataUrl ? "读取中" : "待上传原图"}</span>
                        </div>
                        <div className="mt-1.5 rounded-lg border border-[var(--line)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11.5px] leading-relaxed text-[var(--fg-muted)]">
                            {"滚轮缩放 · 空格+左键拖动画布 · Alt+横拖调笔刷 · Ctrl/Cmd+Z 撤回"}
                        </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                        <button type="button" className={`btn ${mode === "paint" ? "btn-primary" : "btn-secondary"}`} disabled={!image || busy} aria-pressed={mode === "paint"} onClick={() => setMode("paint")}>
                            <Brush className="size-4" />
                            {"画笔"}
                        </button>
                        <button type="button" className={`btn ${mode === "rect" ? "btn-primary" : "btn-secondary"}`} disabled={!image || busy} aria-pressed={mode === "rect"} onClick={() => setMode("rect")}>
                            <SquareDashed className="size-4" />
                            {"矩形"}
                        </button>
                        <button type="button" className={`btn ${mode === "erase" ? "btn-primary" : "btn-secondary"}`} disabled={!image || busy} aria-pressed={mode === "erase"} onClick={() => setMode("erase")}>
                            <Eraser className="size-4" />
                            {"擦除"}
                        </button>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                        <button type="button" className="btn btn-secondary text-xs" disabled={!image || busy} onClick={invertMask} title="反转当前已选与未选区域">
                            <Contrast className="size-3.5" />
                            {"反选区域"}
                        </button>
                        <button type="button" className="btn btn-secondary text-xs" disabled={!image || busy} aria-pressed={!maskVisible} onClick={() => setMaskVisible(current => !current)} title="显示或隐藏遮罩选区">
                            {maskVisible ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                            {maskVisible ? "隐藏选区" : "显示选区"}
                        </button>
                    </div>

                    <div className="flex items-center justify-between rounded-lg border border-[var(--line)] bg-[var(--bg-subtle)] px-2 py-1">
                        <button type="button" className="icon-btn" title={"撤回局部涂抹 (Ctrl/Cmd+Z)"} disabled={busy || !historySize} aria-label={"撤回局部涂抹"} onClick={undoMask}>
                            <Undo2 className="size-4" />
                        </button>
                        <button type="button" className="icon-btn" title={"重做局部涂抹 (Ctrl/Cmd+Shift+Z)"} disabled={busy || !redoSize} aria-label={"重做局部涂抹"} onClick={redoMask}>
                            <Redo2 className="size-4" />
                        </button>
                        <div className="flex items-center gap-1">
                            <button type="button" className="icon-btn" title={"缩小"} disabled={!image || !canZoomOut} aria-label={"缩小"} onClick={zoomOut}>
                                <ZoomOut className="size-4" />
                            </button>
                            <button type="button" className="min-w-14 text-center text-xs font-semibold tabular-nums opacity-70" onClick={resetZoom}>
                                {Math.round(zoom * 100)}%
                            </button>
                            <button type="button" className="icon-btn" title={"放大"} disabled={!image || !canZoomIn} aria-label={"放大"} onClick={zoomIn}>
                                <ZoomIn className="size-4" />
                            </button>
                        </div>
                    </div>

                    <div className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--line)] bg-[var(--bg-subtle)] p-3 sm:grid-cols-2">
                        <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-xs">
                                <span className="font-medium opacity-75">{"笔刷大小"}</span>
                                <span className="font-mono font-semibold tabular-nums">{brushSize}px</span>
                            </div>
                            <input
                                type="range"
                                aria-label="笔刷大小"
                                className="w-full cursor-pointer"
                                disabled={!image || busy}
                                min={8}
                                max={160}
                                step={2}
                                value={brushSize}
                                onChange={(event) => setBrushSize(Number(event.target.value))}
                            />
                        </div>

                        <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-xs">
                                <span className="font-medium opacity-75">{"边缘羽化"}</span>
                                <span className="font-mono font-semibold tabular-nums">{featherPx}px</span>
                            </div>
                            <input
                                type="range"
                                aria-label="边缘羽化"
                                className="w-full cursor-pointer"
                                disabled={!image || busy}
                                min={0}
                                max={24}
                                step={1}
                                value={featherPx}
                                onChange={(event) => setFeatherPx(Number(event.target.value))}
                            />
                        </div>
                    </div>

                    <div className="space-y-1.5">
                        <div className="text-xs font-medium opacity-75">{"修改要求"}</div>
                        <textarea
                            aria-label="修改要求"
                            className="input-field w-full"
                            maxLength={3800}
                            disabled={busy}
                            rows={4}
                            value={prompt}
                            aria-invalid={error && !prompt.trim() ? true : undefined}
                            placeholder={"例如：把选中区域改成金属材质，保持原图光影"}
                            onChange={(event) => {
                                setPrompt(event.target.value);
                                setError("");
                            }}
                        />
                        {error ? <div role="alert" className="text-xs font-medium text-[#ef4444]">{error}</div> : null}
                    </div>

                    {controls}

                    <div className="mask-editor-actions mt-auto flex items-center justify-between gap-2">
                        <button type="button" className="btn btn-secondary" disabled={!image || busy} onClick={resetMask}>
                            <RotateCcw className="size-4" />
                            {"重置"}
                        </button>
                        <div className="flex items-center gap-2">
                            {allowExport && <button type="button" className="btn btn-secondary" disabled={!image || busy} onClick={() => submit(false)}>
                                <ImagePlus className="size-4" />
                                {"导出到画布"}
                            </button>}
                            <button type="button" className="btn btn-primary" disabled={!image || busy || generateDisabled} onClick={() => submit(true)}>
                                {busy ? <LoaderCircle className="size-4 animate-spin" /> : <WandSparkles className="size-4" />}
                                {"立刻生成"}
                            </button>
                        </div>
                    </div>
                </div>
            </div>
    );
}

function readCanvasPoint(canvas: HTMLCanvasElement, clientX: number, clientY: number) {
    const rect = canvas.getBoundingClientRect();
    return {
        x: ((clientX - rect.left) / Math.max(1, rect.width)) * canvas.width,
        y: ((clientY - rect.top) / Math.max(1, rect.height)) * canvas.height,
    };
}

function clampBrushSize(value: number) {
    return Math.min(160, Math.max(8, Math.round(value / 2) * 2));
}

function clearCanvas(canvas: HTMLCanvasElement | null) {
    const context = canvas?.getContext("2d", { willReadFrequently: true });
    if (!canvas || !context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
}

function drawMaskStroke(context: CanvasRenderingContext2D, from: { x: number; y: number }, to: { x: number; y: number }, size: number) {
    if (from.x === to.x && from.y === to.y) {
        context.beginPath();
        context.arc(to.x, to.y, size / 2, 0, Math.PI * 2);
        context.fill();
        return;
    }
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
}

function configureStrokeContext(context: CanvasRenderingContext2D, stroke: MaskStroke) {
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = stroke.size;
    context.globalCompositeOperation = stroke.mode === "paint" ? "source-over" : "destination-out";
    context.strokeStyle = "#000";
    context.fillStyle = "#000";
}

function configurePreviewStrokeContext(context: CanvasRenderingContext2D, stroke: MaskStroke) {
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = stroke.size;
    context.globalCompositeOperation = stroke.mode === "paint" ? "source-over" : "destination-out";
    context.strokeStyle = maskOverlayColor;
    context.fillStyle = maskOverlayColor;
}

function replayMask(strokes: MaskStroke[], maskCanvas: HTMLCanvasElement | null, previewCanvas: HTMLCanvasElement | null) {
    const context = maskCanvas?.getContext("2d", { willReadFrequently: true });
    const previewContext = previewCanvas?.getContext("2d");
    if (!maskCanvas || !context || !previewCanvas || !previewContext) return;
    context.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
    previewContext.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    for (const stroke of strokes) {
        if (stroke.mode === "invert") {
            const imgData = context.getImageData(0, 0, maskCanvas.width, maskCanvas.height);
            const data = imgData.data;
            for (let i = 0; i < data.length; i += 4) {
                const nextAlpha = 255 - data[i + 3];
                data[i] = 0;
                data[i + 1] = 0;
                data[i + 2] = 0;
                data[i + 3] = nextAlpha;
            }
            context.putImageData(imgData, 0, 0);
            previewContext.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
            previewContext.globalCompositeOperation = "source-over";
            previewContext.drawImage(maskCanvas, 0, 0);
            previewContext.globalCompositeOperation = "source-in";
            previewContext.fillStyle = maskOverlayColor;
            previewContext.fillRect(0, 0, previewCanvas.width, previewCanvas.height);
            continue;
        }
        if (stroke.mode === "rect") {
            const p0 = stroke.points[0];
            const p1 = stroke.points[1] || p0;
            if (!p0 || !p1) continue;
            const left = Math.min(p0.x, p1.x);
            const top = Math.min(p0.y, p1.y);
            const width = Math.max(2, Math.abs(p1.x - p0.x));
            const height = Math.max(2, Math.abs(p1.y - p0.y));
            context.globalCompositeOperation = "source-over";
            context.fillStyle = "#000";
            context.fillRect(left, top, width, height);
            previewContext.globalCompositeOperation = "source-over";
            previewContext.fillStyle = maskOverlayColor;
            previewContext.fillRect(left, top, width, height);
            continue;
        }
        configureStrokeContext(context, stroke);
        configurePreviewStrokeContext(previewContext, stroke);
        stroke.points.forEach((point, index) => {
            const previous = stroke.points[index - 1] || point;
            drawMaskStroke(context, previous, point, stroke.size);
            drawMaskStroke(previewContext, previous, point, stroke.size);
        });
    }
}

function canvasHasPaint(canvas: HTMLCanvasElement) {
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return false;
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let index = 3; index < data.length; index += 4) {
        if (data[index] > 0) return true;
    }
    return false;
}

function buildMaskOverlay(image: HTMLImageElement, selectionCanvas: HTMLCanvasElement) {
    const canvas = document.createElement("canvas");
    canvas.width = selectionCanvas.width;
    canvas.height = selectionCanvas.height;
    const context = canvas.getContext("2d");
    if (!context) return selectionCanvas.toDataURL("image/png");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const overlay = document.createElement("canvas");
    overlay.width = canvas.width;
    overlay.height = canvas.height;
    const overlayContext = overlay.getContext("2d");
    if (!overlayContext) return canvas.toDataURL("image/png");
    overlayContext.drawImage(selectionCanvas, 0, 0);
    overlayContext.globalCompositeOperation = "source-in";
    overlayContext.fillStyle = maskOverlayColor;
    overlayContext.fillRect(0, 0, overlay.width, overlay.height);
    context.globalAlpha = maskOverlayAlpha;
    context.drawImage(overlay, 0, 0);
    return canvas.toDataURL("image/png");
}

/** OpenAI-compatible mask: preserve opaque pixels and edit transparent pixels. */
export function buildInpaintMask(selection: HTMLCanvasElement, featherPx = 0): string {
    const mask = document.createElement('canvas');
    mask.width = selection.width;
    mask.height = selection.height;
    const context = mask.getContext('2d');
    if (!context) throw new Error('浏览器无法创建蒙版');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, mask.width, mask.height);
    context.globalCompositeOperation = 'destination-out';
    if (featherPx > 0) {
        context.filter = `blur(${Math.min(24, Math.max(0, Math.round(featherPx)))}px)`;
    }
    context.drawImage(selection, 0, 0);
    context.filter = 'none';
    return mask.toDataURL('image/png');
}
