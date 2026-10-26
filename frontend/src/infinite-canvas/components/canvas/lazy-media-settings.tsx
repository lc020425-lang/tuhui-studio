import { lazy, Suspense, type ComponentProps } from "react";

const VideoSettings = lazy(() => import("./canvas-video-settings-popover").then(module => ({ default: module.CanvasVideoSettingsPopover })));
const AudioSettings = lazy(() => import("./canvas-audio-settings-popover").then(module => ({ default: module.CanvasAudioSettingsPopover })));

export function CanvasVideoSettingsPopover(props: ComponentProps<typeof VideoSettings>) {
    return <Suspense fallback={<span role="status">加载视频设置…</span>}><VideoSettings {...props} /></Suspense>;
}
export function CanvasAudioSettingsPopover(props: ComponentProps<typeof AudioSettings>) {
    return <Suspense fallback={<span role="status">加载音频设置…</span>}><AudioSettings {...props} /></Suspense>;
}
