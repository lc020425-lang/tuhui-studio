import { AlertCircle, Download, Maximize2 } from 'lucide-react';
import type { AgentChatImageView, AgentImageStatus } from '../../api/agent';
import { ProgressiveImage } from '../common/ProgressiveImage';

interface AgentImageGridProps {
  images: AgentChatImageView[];
  /** 打开大图预览。 */
  onPreview: (url: string) => void;
}

const STATUS_TEXT: Record<AgentImageStatus, string> = {
  pending: '排队中',
  running: '生成中',
  completed: '已完成',
  failed: '生成失败',
};

/**
 * 文件空间中按生成顺序展示图片。占位与结果使用同一尺寸，避免状态更新引起布局跳动。
 */
export function AgentImageGrid({ images, onPreview }: AgentImageGridProps) {
  if (images.length === 0) return null;
  const ordered = [...images].sort((left, right) => left.position - right.position);
  const single = ordered.length <= 1;

  return (
    <div className={'agent-images' + (single ? ' is-single' : '')}>
      {ordered.map(image => {
        const done = image.status === 'completed' && image.imageUrl;
        const failed = image.status === 'failed';
        return (
          <figure key={image.id} className="agent-image">
            {done ? (
              <button
                type="button"
                className="agent-image-open"
                onClick={() => onPreview(image.imageUrl as string)}
                aria-label={`查看第 ${image.position} 张图大图`}
              >
                <ProgressiveImage
                  src={image.imageUrl as string}
                  placeholder={image.thumbnailUrl || undefined}
                  alt={image.prompt || `第 ${image.position} 张图`}
                />
                <span className="agent-image-zoom"><Maximize2 size={13} /></span>
              </button>
            ) : (
              <div className={'agent-image-placeholder' + (failed ? ' is-failed' : '')}>
                {failed ? (
                  <>
                    <AlertCircle size={18} />
                    <span>{image.error || STATUS_TEXT.failed}</span>
                  </>
                ) : (
                  <>
                    <span role="status" aria-label={STATUS_TEXT[image.status]} className="spinner h-7 w-7" />
                    <span>{STATUS_TEXT[image.status]}</span>
                  </>
                )}
              </div>
            )}

            {done && <a className="agent-image-download" href={image.imageUrl!} download={'assistant-' + image.id + '.png'} aria-label={'下载第 ' + image.position + ' 张图片'} title="下载图片"><Download size={15} /></a>}
            {ordered.length > 1 && (
              <span className="badge badge-on-media agent-image-index tabular">{image.position}/{ordered.length}</span>
            )}
          </figure>
        );
      })}
    </div>
  );
}
