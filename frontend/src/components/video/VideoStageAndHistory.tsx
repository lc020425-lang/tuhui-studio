import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  Clock3,
  Copy,
  Download,
  ExternalLink,
  FastForward,
  Film,
  Gem,
  LoaderCircle,
  Pin,
  Plus,
  RotateCcw,
  Scissors,
  Sparkles,
  Trash2,
} from 'lucide-react';
import toast from 'react-hot-toast';
import type { VideoGeneration } from '../../api';
import { useAssetTray } from '../../services/assetTray';
import {
  VIDEO_MODE_LABELS,
  VIDEO_STATUS_LABELS,
  aspectRatioForSize,
  durationSecondsFromVideo,
  formatElapsed,
  formatVideoDate,
  resolutionTierForSize,
} from './videoPresets';

function statusIcon(video: VideoGeneration) {
  if (video.status === 'completed') return <CheckCircle2 size={14} style={{ color: 'var(--status-success)' }} />;
  if (video.status === 'failed') return <AlertCircle size={14} style={{ color: 'var(--status-danger)' }} />;
  return <LoaderCircle size={14} className="animate-spin" style={{ color: 'var(--theme-primary)' }} />;
}

export interface VideoMediaMetadata {
  url: string;
  width: number;
  height: number;
  duration: number;
}

type HistoryFilter = 'all' | 'active' | 'completed' | 'failed';

function captureVisibleVideoFrame(videoEl: HTMLVideoElement): string | null {
  const width = videoEl.videoWidth;
  const height = videoEl.videoHeight;
  if (!width || !height) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(videoEl, 0, 0, width, height);
  return canvas.toDataURL('image/jpeg', 0.93);
}

async function captureLastFrameFromUrl(src: string, fallbackEl: HTMLVideoElement | null): Promise<string | null> {
  try {
    return await new Promise<string | null>((resolve, reject) => {
      const probe = document.createElement('video');
      probe.crossOrigin = 'anonymous';
      probe.muted = true;
      probe.playsInline = true;
      probe.preload = 'auto';
      const cleanup = () => {
        probe.removeAttribute('src');
        probe.load();
      };
      const timer = window.setTimeout(() => {
        cleanup();
        reject(new Error('timeout'));
      }, 8_000);
      probe.onloadedmetadata = () => {
        const targetTime = Number.isFinite(probe.duration) && probe.duration > 0.12
          ? Math.max(0, probe.duration - 0.08)
          : 0;
        try {
          probe.currentTime = targetTime;
        } catch {
          window.clearTimeout(timer);
          cleanup();
          resolve(fallbackEl ? captureVisibleVideoFrame(fallbackEl) : null);
        }
      };
      probe.onseeked = () => {
        window.clearTimeout(timer);
        try {
          const dataUrl = captureVisibleVideoFrame(probe);
          cleanup();
          resolve(dataUrl);
        } catch (err) {
          cleanup();
          reject(err);
        }
      };
      probe.onerror = () => {
        window.clearTimeout(timer);
        cleanup();
        reject(new Error('video load failed'));
      };
      probe.src = src;
    });
  } catch {
    if (fallbackEl) {
      try {
        return captureVisibleVideoFrame(fallbackEl);
      } catch {
        return null;
      }
    }
    return null;
  }
}

export function VideoStageAndHistory({
  loading,
  videos,
  selectedVideo,
  mediaInfo,
  canEditVideo,
  canExtendVideo,
  deletingId,
  onSelectVideo,
  onLoadedMetadata,
  onReuseVideo,
  onEditVideo,
  onExtendVideo,
  onContinueFromLastFrame,
  onSendFrameToStudio,
  onDeleteVideo,
}: {
  loading: boolean;
  videos: VideoGeneration[];
  selectedVideo: VideoGeneration | null;
  mediaInfo: VideoMediaMetadata | null;
  canEditVideo: boolean;
  canExtendVideo: boolean;
  deletingId: string;
  onSelectVideo: (id: string) => void;
  onLoadedMetadata: (info: VideoMediaMetadata) => void;
  onReuseVideo: (video: VideoGeneration) => void;
  onEditVideo: (video: VideoGeneration) => void;
  onExtendVideo: (video: VideoGeneration) => void;
  onContinueFromLastFrame: (video: VideoGeneration, frameDataUrl: string) => Promise<void>;
  onSendFrameToStudio: (video: VideoGeneration, frameDataUrl: string, target: 'workspace' | 'gemini-studio') => void;
  onDeleteVideo: (video: VideoGeneration) => void;
}) {
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [prevSelectedVideoId, setPrevSelectedVideoId] = useState(selectedVideo?.id || '');
  if ((selectedVideo?.id || '') !== prevSelectedVideoId) {
    setPrevSelectedVideoId(selectedVideo?.id || '');
    setConfirmDeleteId('');
  }
  const [capturingAction, setCapturingAction] = useState<'' | 'last-frame' | 'workspace' | 'gemini-studio'>('');
  const playerRef = useRef<HTMLVideoElement | null>(null);
  const { pin, unpin, isPinned } = useAssetTray();
  const selectedPinned = Boolean(selectedVideo?.videoUrl && isPinned(selectedVideo.videoUrl));

  const isSelectedActive = Boolean(
    selectedVideo && ['queued', 'in_progress'].includes(selectedVideo.status),
  );

  useEffect(() => {
    if (!isSelectedActive) return;
    const kick = setTimeout(() => setNowMs(Date.now()), 0);
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearTimeout(kick);
      clearInterval(id);
    };
  }, [isSelectedActive, selectedVideo?.id]);

  const counts = useMemo(() => {
    let active = 0;
    let completed = 0;
    let failed = 0;
    for (const v of videos) {
      if (v.status === 'completed') completed += 1;
      else if (v.status === 'failed') failed += 1;
      else active += 1;
    }
    return { all: videos.length, active, completed, failed };
  }, [videos]);

  const filteredVideos = useMemo(() => {
    if (filter === 'all') return videos;
    if (filter === 'active') return videos.filter(v => ['queued', 'in_progress'].includes(v.status));
    return videos.filter(v => v.status === filter);
  }, [videos, filter]);

  const elapsedSeconds = selectedVideo
    ? Math.max(0, Math.floor((nowMs - new Date(selectedVideo.createdAt).getTime()) / 1000))
    : 0;

  const copyPrompt = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('提示词已复制');
    } catch {
      toast.error('复制失败');
    }
  };

  const handleDeleteClick = (video: VideoGeneration) => {
    if (confirmDeleteId === video.id) {
      setConfirmDeleteId('');
      onDeleteVideo(video);
    } else {
      setConfirmDeleteId(video.id);
    }
  };

  const handleLastFrameContinue = async (video: VideoGeneration) => {
    if (!video.videoUrl || capturingAction) return;
    setCapturingAction('last-frame');
    try {
      const frame = await captureLastFrameFromUrl(video.videoUrl, playerRef.current);
      if (!frame) {
        toast.error('无法从当前视频提取尾帧，请等待视频加载完成再试');
        return;
      }
      await onContinueFromLastFrame(video, frame);
    } finally {
      setCapturingAction('');
    }
  };

  const handleFrameHandoff = (video: VideoGeneration, target: 'workspace' | 'gemini-studio') => {
    if (!playerRef.current || capturingAction) return;
    setCapturingAction(target);
    try {
      const frame = captureVisibleVideoFrame(playerRef.current);
      if (!frame) {
        toast.error('请等待视频画面加载完成后再截帧');
        return;
      }
      onSendFrameToStudio(video, frame, target);
    } catch {
      toast.error('当前视频源不支持直接画布截帧');
    } finally {
      setCapturingAction('');
    }
  };

  return (
    <section className="video-preview" aria-label="视频结果">
      <div className="video-showcase-card">
        <div className="video-stage">
          {!selectedVideo ? (
            <div className="empty-state">
              <span className="empty-state-icon">
                <Film size={20} />
              </span>
              <p className="empty-state-title">{loading ? '正在加载视频任务…' : 'AI 视频创作台已就绪'}</p>
              <p className="empty-state-text">
                支持 Gemini Omni 原生 4K / 40s 续写、Grok 1.5、Seedance 2.5 与 Wan 3.0。选择模式或点快捷场景即可开拍。
              </p>
            </div>
          ) : selectedVideo.status === 'completed' && selectedVideo.videoUrl ? (
            <video
              ref={playerRef}
              key={selectedVideo.videoUrl}
              src={selectedVideo.videoUrl}
              crossOrigin="anonymous"
              controls
              playsInline
              className="video-player"
              onLoadedMetadata={event => {
                const player = event.currentTarget;
                if (player.videoWidth > 0 && player.videoHeight > 0) {
                  onLoadedMetadata({
                    url: selectedVideo.videoUrl!,
                    width: player.videoWidth,
                    height: player.videoHeight,
                    duration: player.duration,
                  });
                }
              }}
            />
          ) : selectedVideo.acceptanceState === 'unknown_acceptance' ? (
            <div className="video-stage-message">
              <AlertCircle size={28} />
              <p className="font-medium">受理未知 · 待核对</p>
              <p className="max-w-lg text-xs leading-5">
                供应商可能已经受理。任务已保留，不会自动重新创建或假称取消；暂不能查询时请联系管理员核对。
              </p>
            </div>
          ) : selectedVideo.status === 'failed' ? (
            <div className="video-stage-message is-failed">
              <AlertCircle size={28} />
              <p className="font-medium">视频生成失败</p>
              <p className="max-w-lg text-xs leading-5 opacity-85">{selectedVideo.error || '供应商未返回错误详情'}</p>
              <button
                type="button"
                onClick={() => onReuseVideo(selectedVideo)}
                className="btn-outline btn-sm mt-2"
              >
                <RotateCcw size={13} />
                回填参数修改重试
              </button>
            </div>
          ) : (
            <div className="video-stage-message">
              <span className="spinner h-8 w-8" />
              <p className="font-medium">
                {VIDEO_STATUS_LABELS[selectedVideo.status]}
                <span className="ml-2 tabular text-xs font-normal opacity-75">已耗时 {formatElapsed(elapsedSeconds)}</span>
              </p>
              {selectedVideo.progress > 0 ? (
                <>
                  <div className="progress w-full max-w-xs">
                    <span style={{ width: `${selectedVideo.progress}%` }} />
                  </div>
                  <p className="tabular text-xs opacity-75">{selectedVideo.progress}%</p>
                </>
              ) : (
                <p className="text-xs opacity-75">正在等待上游渲染完成（4K 或续写任务需 1–5 分钟，页面将自动刷新）。</p>
              )}
              {selectedVideo.pollWarning && (
                <p role="status" className="text-xs">
                  {selectedVideo.pollWarning}
                </p>
              )}
            </div>
          )}
          {selectedVideo && (
            <span
              className={
                'badge video-stage-status ' +
                (selectedVideo.status === 'completed'
                  ? 'badge-success'
                  : selectedVideo.status === 'failed'
                    ? 'badge-danger'
                    : 'badge-accent')
              }
            >
              {statusIcon(selectedVideo)}
              {VIDEO_STATUS_LABELS[selectedVideo.status]}
            </span>
          )}
        </div>

        {selectedVideo && (
          <div className="video-meta">
            <div className="min-w-0 flex-1">
              <p className="video-meta-prompt" title={selectedVideo.prompt}>
                {selectedVideo.prompt || '（未填提示词 · 图生视频）'}
              </p>
              <div className="video-meta-specs">
                <span className="video-meta-chip video-meta-chip-accent">
                  {VIDEO_MODE_LABELS[selectedVideo.mode] || selectedVideo.mode}
                </span>
                <span className="video-meta-chip" title={selectedVideo.model}>
                  {selectedVideo.model}
                </span>
                {selectedVideo.mode !== 'edit' && (
                  <>
                    <span className="video-meta-chip tabular">
                      请求尺寸 {selectedVideo.width} × {selectedVideo.height}
                    </span>
                    <span className="video-meta-chip tabular">
                      {resolutionTierForSize(selectedVideo.width, selectedVideo.height)} ·{' '}
                      {aspectRatioForSize(selectedVideo.width, selectedVideo.height)} ·{' '}
                      {durationSecondsFromVideo(selectedVideo)} 秒
                    </span>
                  </>
                )}
                {mediaInfo?.url === selectedVideo.videoUrl && (
                  <>
                    <span className="video-meta-chip tabular">
                      实际输出 {mediaInfo.width} × {mediaInfo.height}
                    </span>
                    {Number.isFinite(mediaInfo.duration) && (
                      <span className="video-meta-chip tabular">
                        实际时长 {mediaInfo.duration.toFixed(2)} 秒
                      </span>
                    )}
                  </>
                )}
                <span className="video-meta-chip tabular">{formatVideoDate(selectedVideo.createdAt)}</span>
              </div>
            </div>

            <div className="video-meta-actions">
              <button
                type="button"
                onClick={() => onReuseVideo(selectedVideo)}
                className="btn-outline btn-sm"
                title="将提示词、模型与参数回填到左侧表单"
              >
                <RotateCcw size={13} />
                <span>复用参数</span>
              </button>
              {selectedVideo.status === 'completed' && selectedVideo.videoUrl && (
                <>
                  <button
                    type="button"
                    disabled={Boolean(capturingAction)}
                    onClick={() => void handleLastFrameContinue(selectedVideo)}
                    className="btn-outline btn-sm"
                    title="自动截取视频最后一帧作为下一镜首帧（全模型通用续拍）"
                  >
                    {capturingAction === 'last-frame' ? (
                      <LoaderCircle size={13} className="animate-spin" />
                    ) : (
                      <Camera size={13} />
                    )}
                    <span>尾帧续拍</span>
                  </button>
                  {canExtendVideo && (
                    <button
                      type="button"
                      onClick={() => onExtendVideo(selectedVideo)}
                      className="btn-outline btn-sm"
                      title="送入视频续写模式无缝延长镜头（Gemini Omni 最高 40s）"
                    >
                      <FastForward size={13} />
                      <span>视频续写</span>
                    </button>
                  )}
                  {canEditVideo && (
                    <button
                      type="button"
                      onClick={() => onEditVideo(selectedVideo)}
                      className="btn-outline btn-sm"
                      title="将此视频送入视频编辑模式继续修改"
                    >
                      <Scissors size={13} />
                      <span>二次编辑</span>
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={Boolean(capturingAction)}
                    onClick={() => handleFrameHandoff(selectedVideo, 'workspace')}
                    className="btn-ghost btn-sm"
                    title="截取当前播放画面送入 GPT 电商工坊精修"
                  >
                    <Sparkles size={13} />
                    <span>截帧→GPT</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(capturingAction)}
                    onClick={() => handleFrameHandoff(selectedVideo, 'gemini-studio')}
                    className="btn-ghost btn-sm"
                    title="截取当前播放画面送入 Gemini 创意工坊 4K 重绘"
                  >
                    <Gem size={13} />
                    <span>截帧→Gemini</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!selectedVideo.videoUrl) return;
                      if (selectedPinned) {
                        unpin(selectedVideo.videoUrl);
                        toast('已移出跨工坊托盘');
                      } else {
                        pin({
                          kind: 'video',
                          url: selectedVideo.videoUrl,
                          prompt: selectedVideo.prompt,
                          sourceStudio: '视频工坊',
                          width: selectedVideo.width,
                          height: selectedVideo.height,
                        });
                        toast.success('成片已收入右侧跨工坊中转托盘');
                      }
                    }}
                    className={'btn-ghost btn-sm' + (selectedPinned ? ' text-[var(--accent-text)]' : '')}
                    aria-pressed={selectedPinned}
                    title="暂存至右侧跨工坊中转托盘，可一键放入灵感白板或续写"
                  >
                    {selectedPinned ? <Check size={13} /> : <Pin size={13} />}
                    <span>{selectedPinned ? '已入托盘' : '入托盘'}</span>
                  </button>
                </>
              )}
              {selectedVideo.prompt && (
                <button
                  type="button"
                  onClick={() => void copyPrompt(selectedVideo.prompt)}
                  className="icon-btn icon-btn-outline"
                  aria-label="复制提示词"
                  title="复制提示词"
                >
                  <Copy size={14} />
                </button>
              )}
              {selectedVideo.videoUrl && (
                <>
                  <a
                    href={selectedVideo.videoUrl}
                    download
                    className="icon-btn icon-btn-outline"
                    aria-label="下载视频"
                    title="下载 MP4"
                  >
                    <Download size={14} />
                  </a>
                  <a
                    href={selectedVideo.videoUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="icon-btn icon-btn-outline"
                    aria-label="新窗口打开"
                    title="新窗口打开"
                  >
                    <ExternalLink size={14} />
                  </a>
                </>
              )}
              {['completed', 'failed'].includes(selectedVideo.status) && (
                <button
                  type="button"
                  onClick={() => handleDeleteClick(selectedVideo)}
                  disabled={deletingId === selectedVideo.id}
                  className={
                    confirmDeleteId === selectedVideo.id
                      ? 'btn-danger btn-sm'
                      : 'icon-btn icon-btn-outline icon-btn-danger'
                  }
                  aria-label="删除视频任务"
                  title={confirmDeleteId === selectedVideo.id ? '再次点击确认删除' : '删除记录'}
                >
                  {deletingId === selectedVideo.id ? (
                    <LoaderCircle size={14} className="animate-spin" />
                  ) : (
                    <Trash2 size={14} />
                  )}
                  {confirmDeleteId === selectedVideo.id && <span>确认删除</span>}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {videos.length > 0 && (
        <div className="video-filmstrip-wrap" aria-label="胶片分镜轨道">
          <div className="video-filmstrip-head">
            <div className="flex items-center gap-2">
              <Film size={14} className="text-[var(--accent-text)]" />
              <strong className="text-xs font-semibold text-[var(--fg)]">多镜头胶片轨道</strong>
              <span className="text-[11px] text-[var(--fg-subtle)] tabular">
                共 {videos.length} 镜 · 累计约{' '}
                {videos.reduce((sum, item) => sum + durationSecondsFromVideo(item), 0)}s
              </span>
            </div>
            <span className="text-[11px] text-[var(--fg-subtle)] hidden sm:inline">
              点选任一镜头切换审片，右侧虚线槽可无缝续拍下一镜
            </span>
          </div>
          <div className="video-filmstrip-track">
            {videos.slice(0, 14).map((shot, idx) => {
              const active = shot.id === selectedVideo?.id;
              return (
                <button
                  key={shot.id}
                  type="button"
                  onClick={() => onSelectVideo(shot.id)}
                  className={'video-filmstrip-shot' + (active ? ' is-active' : '')}
                  aria-label={`切换至第 ${idx + 1} 镜`}
                  title={shot.prompt || '图生视频'}
                >
                  <div className="video-filmstrip-thumb">
                    {shot.status === 'completed' && shot.videoUrl ? (
                      <video src={shot.videoUrl} muted playsInline preload="metadata" />
                    ) : (
                      statusIcon(shot)
                    )}
                    <span className="video-filmstrip-idx">#{idx + 1}</span>
                    <span className="video-filmstrip-dur">{durationSecondsFromVideo(shot)}s</span>
                  </div>
                  <div className="video-filmstrip-meta">
                    <span className="video-filmstrip-title">{shot.prompt || '（图生视频）'}</span>
                    <span className="video-filmstrip-sub">
                      {VIDEO_MODE_LABELS[shot.mode] || shot.mode} · {VIDEO_STATUS_LABELS[shot.status]}
                    </span>
                  </div>
                </button>
              );
            })}
            {selectedVideo?.status === 'completed' && selectedVideo.videoUrl && (
              <button
                type="button"
                className="video-filmstrip-next"
                onClick={() => {
                  if (canExtendVideo) onExtendVideo(selectedVideo);
                  else void handleLastFrameContinue(selectedVideo);
                }}
                title={canExtendVideo ? '基于当前成片无缝续写下一镜' : '自动抽取当前成片尾帧续拍下一镜'}
              >
                <Plus size={16} />
                <span>{canExtendVideo ? '续写下一镜' : '尾帧续拍'}</span>
              </button>
            )}
          </div>
        </div>
      )}

      <div className="video-history">
        <div className="video-history-header">
          <div className="section-heading">
            <h2 className="page-section-title">任务记录</h2>
            <span className="badge tabular">{filteredVideos.length}</span>
          </div>
          {videos.length > 0 && (
            <div className="video-history-filters" role="group" aria-label="按状态筛选任务">
              {(
                [
                  { id: 'all', label: '全部', count: counts.all },
                  { id: 'active', label: '进行中', count: counts.active },
                  { id: 'completed', label: '已完成', count: counts.completed },
                  { id: 'failed', label: '失败', count: counts.failed },
                ] as const
              ).map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={'video-filter-pill' + (filter === tab.id ? ' is-active' : '')}
                  aria-pressed={filter === tab.id}
                >
                  <span>{tab.label}</span>
                  {tab.count > 0 && <small className="tabular">{tab.count}</small>}
                </button>
              ))}
            </div>
          )}
        </div>

        {filteredVideos.length === 0 ? (
          <div className="video-history-empty">
            {videos.length === 0 ? '提交的视频任务会保存在这里。' : '当前筛选条件下暂无视频任务。'}
          </div>
        ) : (
          <div className="video-history-list">
            {filteredVideos.map(video => (
              <button
                key={video.id}
                type="button"
                onClick={() => onSelectVideo(video.id)}
                className={'video-history-row' + (video.id === selectedVideo?.id ? ' active' : '')}
                aria-current={video.id === selectedVideo?.id ? 'true' : undefined}
              >
                <span className={'video-history-icon is-' + video.status}>{statusIcon(video)}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="video-history-mode-tag">
                      {VIDEO_MODE_LABELS[video.mode] || video.mode}
                    </span>
                    <span className="truncate text-[13.5px] font-medium text-[var(--fg)]">
                      {video.prompt || '（图生视频）'}
                    </span>
                  </span>
                  <span className="video-history-sub tabular">
                    <Clock3 size={11} />
                    <span>{formatVideoDate(video.createdAt)}</span>
                    <span>·</span>
                    <span className="truncate">{video.model}</span>
                    {video.mode !== 'edit' && (
                      <>
                        <span>·</span>
                        <span>
                          {resolutionTierForSize(video.width, video.height)}{' '}
                          {aspectRatioForSize(video.width, video.height)} · {durationSecondsFromVideo(video)}s
                        </span>
                      </>
                    )}
                  </span>
                </span>
                <span
                  className={
                    'video-history-status ' +
                    (video.status === 'failed'
                      ? 'is-failed'
                      : video.status === 'completed'
                        ? 'is-completed'
                        : 'is-active')
                  }
                >
                  {video.acceptanceState === 'unknown_acceptance'
                    ? '受理未知 · 待核对'
                    : video.status === 'in_progress' && video.progress > 0
                      ? `生成中 ${video.progress}%`
                      : VIDEO_STATUS_LABELS[video.status]}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
