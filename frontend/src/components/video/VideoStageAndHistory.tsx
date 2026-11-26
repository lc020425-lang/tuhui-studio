import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  Copy,
  Download,
  ExternalLink,
  Film,
  LoaderCircle,
  RotateCcw,
  Scissors,
  Trash2,
} from 'lucide-react';
import toast from 'react-hot-toast';
import type { VideoGeneration } from '../../api';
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

export function VideoStageAndHistory({
  loading,
  videos,
  selectedVideo,
  mediaInfo,
  canEditVideo,
  deletingId,
  onSelectVideo,
  onLoadedMetadata,
  onReuseVideo,
  onEditVideo,
  onDeleteVideo,
}: {
  loading: boolean;
  videos: VideoGeneration[];
  selectedVideo: VideoGeneration | null;
  mediaInfo: VideoMediaMetadata | null;
  canEditVideo: boolean;
  deletingId: string;
  onSelectVideo: (id: string) => void;
  onLoadedMetadata: (info: VideoMediaMetadata) => void;
  onReuseVideo: (video: VideoGeneration) => void;
  onEditVideo: (video: VideoGeneration) => void;
  onDeleteVideo: (video: VideoGeneration) => void;
}) {
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [confirmDeleteId, setConfirmDeleteId] = useState('');

  const isSelectedActive = Boolean(
    selectedVideo && ['queued', 'in_progress'].includes(selectedVideo.status),
  );

  useEffect(() => {
    if (!isSelectedActive) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isSelectedActive, selectedVideo?.id]);

  useEffect(() => {
    setConfirmDeleteId('');
  }, [selectedVideo?.id]);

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
                支持文生视频、图生视频、首尾帧过渡、多图参考与视频二次编辑。在左侧选择模式并输入镜头描述即可开始。
              </p>
            </div>
          ) : selectedVideo.status === 'completed' && selectedVideo.videoUrl ? (
            <video
              key={selectedVideo.videoUrl}
              src={selectedVideo.videoUrl}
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
                <p className="text-xs opacity-75">正在等待上游渲染完成（通常需 30–120 秒，页面将自动刷新）。</p>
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
              {selectedVideo.status === 'completed' && selectedVideo.videoUrl && canEditVideo && (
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
