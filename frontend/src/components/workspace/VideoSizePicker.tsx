import type { VideoOutputOption } from '../../api';

type VideoSize = VideoOutputOption['sizes'][number];

export function VideoSizePicker({ options, width, height, onChange }: {
  options?: VideoOutputOption;
  width: number;
  height: number;
  onChange: (size: VideoSize) => void;
}) {
  const sizes = options?.sizes || [];
  const selected = sizes.find(size => size.width === width && size.height === height);
  const grok = options?.kind === 'grok';
  const resolutions = (['480p', '720p'] as const).filter(resolution => sizes.some(size => size.resolution === resolution));
  // A tier is explicit, not inferred from the long edge of a portrait video.
  // Invalid inherited dimensions stay invalid until a preset is explicitly selected.
  const displayedResolution = selected?.resolution || sizes[0]?.resolution;
  const presets = grok ? sizes.filter(size => size.resolution === displayedResolution) : sizes;
  const resolutionTarget = (resolution: '480p' | '720p') => sizes.find(size => size.resolution === resolution
    && size.aspectRatio === selected?.aspectRatio) ?? sizes.find(size => size.resolution === resolution);

  return (
    <div className="field">
      <span className="field-label">画面尺寸</span>
      <p className="field-hint">{grok
        ? '先选 480p / 720p 清晰度，再选该档位的预设尺寸。像素值仅供参考，实际尺寸以供应商返回的视频为准。'
        : '按当前通道支持的尺寸提交，实际输出以视频信息为准。'}</p>
      {!sizes.length && <p role="alert" className="field-hint">未获取到视频尺寸能力，请刷新模型配置；暂不能提交。</p>}
      {sizes.length > 0 && !selected && <p role="status" className="field-hint">请选择比例和清晰度。切换模型后，不兼容的旧尺寸不会自动转换。</p>}
      {grok && (
        <div className="field">
          <span className="field-label">清晰度</span>
          <div className="segmented segmented-block" role="group" aria-label="视频清晰度">
            {resolutions.map(resolution => {
              const target = resolutionTarget(resolution);
              return (
                <button key={resolution} type="button"
                  aria-pressed={selected?.resolution === resolution}
                  onClick={() => { if (target) onChange(target); }}>
                  {resolution}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="field">
        {grok && displayedResolution && <span className="field-label">{displayedResolution} 预设尺寸</span>}
        <div className="size-grid" role="group" aria-label={grok ? `${displayedResolution || ''} 预设尺寸`.trim() : '画面尺寸'}>
          {presets.map(size => {
            const ratio = size.aspectRatio;
            const orientation = ['16:9', '4:3'].includes(ratio) ? '横屏' : ['9:16', '3:4'].includes(ratio) ? '竖屏' : ratio === '1:1' ? '方形' : '画面比例';
            return (
              <button key={`${size.width}x${size.height}`} type="button" className="option-tile size-tile"
                aria-pressed={size === selected} onClick={() => onChange(size)}>
                <span>{grok ? `${ratio} ${orientation}` : size.label}</span>
                <small>{size.width} × {size.height}{grok ? '（参考）' : ''}</small>
              </button>
            );
          })}
        </div>
      </div>
      {grok && selected && <p role="status" className="field-hint">已选择 {selected.aspectRatio} · {selected.resolution}，参考尺寸 {selected.width} × {selected.height}</p>}
    </div>
  );
}
