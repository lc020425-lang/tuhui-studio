import {
  AlertCircle,
  CheckCircle2,
  Clock3,
  Download,
  ExternalLink,
  Film,
  LoaderCircle,
} from 'lucide-react';
import type { VideoGeneration } from '../../api';
import {
  VIDEO_STATUS_LABELS,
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

export function VideoStageAndHistory({
  loading,
  videos,
  selectedVideo,
  mediaInfo,
  onSelectVideo,
  onLoadedMetadata,
}: {
  loading: boolean;
  videos: VideoGeneration[];
  selectedVideo: VideoGeneration | null;
  mediaInfo: VideoMediaMetadata | null;
  onSelectVideo: (id: string) => void;
  onLoadedMetadata: (info: VideoMediaMetadata) => void;
}) {
  return (
    <section className="video-preview" aria-label="视频结果">
      <div className="video-showcase-card">
        <div className="video-stage">
          {!selectedVideo ? (
            <div className="empty-state">
              <span className="empty-state-icon">
                <Film size={20} />
              </span>
              <p className="empty-state-title">{loading ? '正在加载视频任务…' : '暂无视频任务'}</p>
              <p className="empty-state-text">在左侧选择清晰度与画面比例并描述镜头动作，提交后结果会显示在这里。</p>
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
              <p className="max-w-lg text-xs leading-5 opacity-80">{selectedVideo.error || '供应商未返回错误详情'}</p>
            </div>
          ) : (
            <div className="video-stage-message">
              <span className="spinner h-8 w-8" />
              <p className="font-medium">{VIDEO_STATUS_LABELS[selectedVideo.status]}</p>
              {selectedVideo.progress > 0 ? (
                <>
                  <div className="progress w-full max-w-xs">
                    <span style={{ width: `${selectedVideo.progress}%` }} />
                  </div>
                  <p className="tabular text-xs opacity-75">{selectedVideo.progress}%</p>
                </>
              ) : (
                <p className="text-xs opacity-75">等待供应商返回真实进度，不预估完成百分比。</p>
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
                {selectedVideo.prompt}
              </p>
              <div className="video-meta-specs">
                <span className="video-meta-chip" title={selectedVideo.model}>
                  {selectedVideo.model}
                </span>
                <span className="video-meta-chip video-meta-chip-accent">
                  {resolutionTierForSize(selectedVideo.width, selectedVideo.height)}
                </span>
                <span className="video-meta-chip tabular">
                  请求尺寸 {selectedVideo.width} × {selectedVideo.height}
                </span>
                {mediaInfo?.url === selectedVideo.videoUrl && (
                  <span className="video-meta-chip tabular">
                    实际输出 {mediaInfo.width} × {mediaInfo.height}
                  </span>
                )}
                <span className="video-meta-chip tabular">请求 {selectedVideo.numFrames} 帧</span>
                {mediaInfo?.url === selectedVideo.videoUrl && Number.isFinite(mediaInfo.duration) && (
                  <span className="video-meta-chip tabular">实际时长 {mediaInfo.duration.toFixed(2)} 秒</span>
                )}
                <span className="video-meta-chip tabular">{formatVideoDate(selectedVideo.createdAt)}</span>
              </div>
              {mediaInfo?.url === selectedVideo.videoUrl &&
                (mediaInfo.width !== selectedVideo.width || mediaInfo.height !== selectedVideo.height) && (
                  <p role="status" className="field-hint mt-2">
                    供应商返回的尺寸与请求不同，下载文件保留实际输出。
                  </p>
                )}
            </div>
            {selectedVideo.videoUrl && (
              <div className="video-meta-actions">
                <a
                  href={selectedVideo.videoUrl}
                  download
                  className="icon-btn icon-btn-outline"
                  aria-label="下载视频"
                  title="下载"
                >
                  <Download size={15} />
                </a>
                <a
                  href={selectedVideo.videoUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="icon-btn icon-btn-outline"
                  aria-label="打开视频"
                  title="新窗口打开"
                >
                  <ExternalLink size={15} />
                </a>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="video-history">
        <div className="section-heading">
          <h2 className="page-section-title">任务记录</h2>
          <span className="badge tabular">{videos.length}</span>
        </div>
        {videos.length === 0 ? (
          <div className="video-history-empty">提交的视频任务会保存在这里。</div>
        ) : (
          <div className="video-history-list">
            {videos.map(video => (
              <button
                key={video.id}
                type="button"
                onClick={() => onSelectVideo(video.id)}
                className={'video-history-row' + (video.id === selectedVideo?.id ? ' active' : '')}
                aria-current={video.id === selectedVideo?.id ? 'true' : undefined}
              >
                <span className={'video-history-icon is-' + video.status}>{statusIcon(video)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-medium text-[var(--fg)]">{video.prompt}</span>
                  <span className="video-history-sub tabular">
                    <Clock3 size={11} />
                    <span>{formatVideoDate(video.createdAt)}</span>
                    <span>·</span>
                    <span className="truncate">{video.model}</span>
                    <span>·</span>
                    <span>
                      {resolutionTierForSize(video.width, video.height)} {video.width}×{video.height}
                    </span>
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
