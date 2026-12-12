import { useEffect, useState } from 'react';
import { useGenerateStore } from '../../store';
import {
  imageQualityOptions,
  isGifImageModel,
  isOpenAIImageModel,
  type ImageBackground,
  type ImageInputFidelity,
  type ImageModeration,
  type ImageOutputFormat,
  type ImageOutputResolution,
  type ImageQualityToken,
  type PublicProvider,
} from '../../api';
import { ParamSelect } from './ParamSelect';

const QUALITY_LABELS: Record<ImageQualityToken, string> = {
  auto: '自动画质', low: '低画质', medium: '中画质', high: '高画质',
  xhigh: '超高画质', max: '最高画质', standard: '标准画质', hd: '高清画质',
};
const BASE_FORMAT_OPTIONS: Array<{ value: ImageOutputFormat; label: string }> = [
  { value: 'png', label: 'PNG' },
  { value: 'jpeg', label: 'JPEG' },
  { value: 'webp', label: 'WebP' },
];
const BACKGROUND_OPTIONS: Array<{ value: ImageBackground; label: string }> = [
  { value: 'transparent', label: '透明底（免抠）' },
  { value: 'opaque', label: '纯色不透明' },
  { value: 'auto', label: '自动背景' },
];
const INPUT_FIDELITY_OPTIONS: Array<{ value: ImageInputFidelity; label: string }> = [
  { value: 'high', label: '高保真（锁细节）' },
  { value: 'low', label: '标准（更自由）' },
];
const MODERATION_OPTIONS: Array<{ value: ImageModeration; label: string }> = [
  { value: 'low', label: '宽松（减少误拒）' },
  { value: 'auto', label: '标准审核' },
];

/** 工作台与蒙版页共用格式控件，直接显示，不再折叠。 */
export function ImageFormatControls({
  block = false,
  provider,
  model: modelOverride,
}: {
  block?: boolean;
  provider?: PublicProvider;
  model?: string;
}) {
  const storeModel = useGenerateStore(state => state.params.model);
  const outputFormat = useGenerateStore(state => state.params.outputFormat);
  const outputBackground = useGenerateStore(state => state.params.outputBackground);
  const compression = useGenerateStore(state => state.params.outputCompression);
  const frameCount = useGenerateStore(state => state.params.outputFrameCount);
  const frameDurationMs = useGenerateStore(state => state.params.outputFrameDurationMs);
  const activeTaskId = useGenerateStore(state => state.activeTaskId);
  const setParams = useGenerateStore(state => state.setParams);
  const [invalidDraft, setInvalidDraft] = useState<string | null>(null);
  const [invalidFrameCountDraft, setInvalidFrameCountDraft] = useState<string | null>(null);
  const [invalidFrameDurationDraft, setInvalidFrameDurationDraft] = useState<string | null>(null);
  const [prevTaskId, setPrevTaskId] = useState(activeTaskId);
  if (activeTaskId !== prevTaskId) {
    setPrevTaskId(activeTaskId);
    setInvalidDraft(null);
    setInvalidFrameCountDraft(null);
    setInvalidFrameDurationDraft(null);
  }

  const effectiveModel = modelOverride ?? storeModel;
  const gifSupported = isGifImageModel(provider, effectiveModel);
  const formatOptions = gifSupported
    ? [...BASE_FORMAT_OPTIONS, { value: 'gif' as const, label: 'GIF' }]
    : BASE_FORMAT_OPTIONS;

  useEffect(() => {
    if (!effectiveModel) return;
    if (provider && !provider.models.includes(effectiveModel)) return;
    if (outputFormat === 'gif' && !gifSupported) {
      setParams({ outputFormat: 'png', outputFrameCount: undefined, outputFrameDurationMs: undefined });
    }
  }, [effectiveModel, gifSupported, outputFormat, provider, setParams]);

  const compressionVisible = outputFormat === 'jpeg' || outputFormat === 'webp';
  const gifVisible = outputFormat === 'gif' && gifSupported;
  const changeFormat = (value: string) => {
    const next = (value || undefined) as ImageOutputFormat | undefined;
    setInvalidDraft(null);
    setInvalidFrameCountDraft(null);
    setInvalidFrameDurationDraft(null);
    setParams({
      outputFormat: next,
      ...(next === 'jpeg' || next === 'webp' ? {} : { outputCompression: undefined }),
      ...(next === 'gif' ? {} : { outputFrameCount: undefined, outputFrameDurationMs: undefined }),
      ...(next === 'jpeg' && outputBackground === 'transparent' ? { outputBackground: undefined } : {}),
    });
  };
  const changeCompression = (raw: string) => {
    const value = /^\d+$/.test(raw) ? Number(raw) : undefined;
    const valid = value !== undefined && value >= 0 && value <= 100;
    setInvalidDraft(raw !== '' && !valid ? raw : null);
    setParams({ outputCompression: valid ? value : undefined });
  };
  const changeFrameCount = (raw: string) => {
    const value = /^\d+$/.test(raw) ? Number(raw) : undefined;
    const valid = value !== undefined && value >= 1 && value <= 120;
    setInvalidFrameCountDraft(raw !== '' && !valid ? raw : null);
    setParams({ outputFrameCount: valid ? value : undefined });
  };
  const changeFrameDurationMs = (raw: string) => {
    const value = /^\d+$/.test(raw) ? Number(raw) : undefined;
    const valid = value !== undefined && value >= 10 && value <= 10_000;
    setInvalidFrameDurationDraft(raw !== '' && !valid ? raw : null);
    setParams({ outputFrameDurationMs: valid ? value : undefined });
  };
  const formatSelect = <ParamSelect block={block} ariaLabel="输出格式" value={outputFormat || ''} onChange={changeFormat}>
    <option value="">{block ? '模型默认' : '格式：模型默认'}</option>
    {formatOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
  </ParamSelect>;

  return <>
    {block ? <label className="field"><span className="field-label">输出格式</span>{formatSelect}</label> : formatSelect}
    {compressionVisible && <label className={block ? 'field' : 'image-output-compression'}>
      <span className="field-label">压缩率{block && <small>0–100，可不填</small>}</span>
      <input className="input-field" aria-label="压缩率" aria-invalid={invalidDraft !== null || undefined} inputMode="numeric" type="number"
        min={0} max={100} step={1} value={invalidDraft ?? (compression === undefined ? '' : String(compression))}
        placeholder={block ? '留空使用模型默认' : '默认'} onChange={event => changeCompression(event.target.value)} />
      {invalidDraft !== null && <span className="field-error">请输入 0–100 的整数</span>}
    </label>}
    {gifVisible && <>
      <label className={block ? 'field' : 'image-output-compression'}>
        <span className="field-label">帧数{block && <small>1–120，可不填</small>}</span>
        <input className="input-field" aria-label="帧数" aria-invalid={invalidFrameCountDraft !== null || undefined} inputMode="numeric" type="number"
          min={1} max={120} step={1} value={invalidFrameCountDraft ?? (frameCount === undefined ? '' : String(frameCount))}
          placeholder={block ? '留空使用模型默认' : '帧数'} onChange={event => changeFrameCount(event.target.value)} />
        {invalidFrameCountDraft !== null && <span className="field-error">请输入 1–120 的整数</span>}
      </label>
      <label className={block ? 'field' : 'image-output-compression'}>
        <span className="field-label">帧间隔 (ms){block && <small>10–10000，可不填</small>}</span>
        <input className="input-field" aria-label="帧间隔 (ms)" aria-invalid={invalidFrameDurationDraft !== null || undefined} inputMode="numeric" type="number"
          min={10} max={10_000} step={10} value={invalidFrameDurationDraft ?? (frameDurationMs === undefined ? '' : String(frameDurationMs))}
          placeholder={block ? '留空使用模型默认' : '帧间隔'} onChange={event => changeFrameDurationMs(event.target.value)} />
        {invalidFrameDurationDraft !== null && <span className="field-error">请输入 10–10000 的整数</span>}
      </label>
    </>}
  </>;
}

/** 画质按模型能力提供，管理员配置只能进一步收窄；GPT-Image 额外开放透明底、参考保真与审核档位。 */
export function ImageOutputControls({ labels = false, provider }: { labels?: boolean; provider?: PublicProvider }) {
  const model = useGenerateStore(state => state.params.model);
  const resolution = useGenerateStore(state => state.params.outputResolution);
  const quality = useGenerateStore(state => state.params.outputQuality);
  const outputFormat = useGenerateStore(state => state.params.outputFormat);
  const background = useGenerateStore(state => state.params.outputBackground);
  const inputFidelity = useGenerateStore(state => state.params.outputInputFidelity);
  const moderation = useGenerateStore(state => state.params.outputModeration);
  const setParams = useGenerateStore(state => state.setParams);
  const options = provider?.imageOptions?.[model];
  const qualityTokens = imageQualityOptions(provider, model);
  const gptImage = isOpenAIImageModel(model);
  const showNativeGptParams = gptImage && provider?.supportsNativeOpenAIParams !== false;
  const validResolution = resolution && options?.resolutions.includes(resolution) ? resolution : undefined;
  const validQuality = quality && qualityTokens.includes(quality) ? quality : undefined;
  useEffect(() => {
    if (!provider?.models.includes(model)) return;
    if (resolution !== validResolution || quality !== validQuality) setParams({ outputResolution: validResolution, outputQuality: validQuality });
  }, [provider, model, resolution, quality, validResolution, validQuality, setParams]);

  const changeBackground = (value: string) => {
    const next = (value || undefined) as ImageBackground | undefined;
    if (next === 'transparent' && outputFormat === 'jpeg') {
      setParams({ outputBackground: next, outputFormat: 'png', outputCompression: undefined });
      return;
    }
    setParams({ outputBackground: next });
  };

  const resolutionSelect = (
    <ParamSelect block={labels} ariaLabel="清晰度" value={validResolution || ''} disabled={!options?.resolutions.length}
      onChange={value => { if (!value || options?.resolutions.includes(value as ImageOutputResolution)) setParams({ outputResolution: (value || undefined) as ImageOutputResolution | undefined }); }}>
      <option value="">{labels ? '模型默认' : '清晰度：模型默认'}</option>
      {options?.resolutions.map(value => <option key={value} value={value}>{value.toUpperCase()}</option>)}
    </ParamSelect>
  );
  const qualitySelect = (
    <ParamSelect block={labels} ariaLabel="画质" value={validQuality || ''} disabled={!qualityTokens.length}
      onChange={value => { if (!value || qualityTokens.includes(value as ImageQualityToken)) setParams({ outputQuality: (value || undefined) as ImageQualityToken | undefined }); }}>
      <option value="">{labels ? '模型默认' : '画质：模型默认'}</option>
      {qualityTokens.map(value => <option key={value} value={value}>{QUALITY_LABELS[value]}</option>)}
    </ParamSelect>
  );
  const backgroundSelect = showNativeGptParams ? (
    <ParamSelect block={labels} ariaLabel="背景" value={background || ''} onChange={changeBackground}>
      <option value="">{labels ? '模型默认' : '背景：默认'}</option>
      {BACKGROUND_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </ParamSelect>
  ) : null;
  const fidelitySelect = showNativeGptParams ? (
    <ParamSelect block={labels} ariaLabel="参考保真" value={inputFidelity || ''}
      onChange={value => setParams({ outputInputFidelity: (value || undefined) as ImageInputFidelity | undefined })}>
      <option value="">{labels ? '模型默认（图生图生效）' : '保真：默认'}</option>
      {INPUT_FIDELITY_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </ParamSelect>
  ) : null;
  const moderationSelect = showNativeGptParams ? (
    <ParamSelect block={labels} ariaLabel="审核档位" value={moderation || ''}
      onChange={value => setParams({ outputModeration: (value || undefined) as ImageModeration | undefined })}>
      <option value="">{labels ? '模型默认' : '审核：默认'}</option>
      {MODERATION_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </ParamSelect>
  ) : null;

  if (!labels) {
    return <>
      {resolutionSelect}
      {qualitySelect}
      <ImageFormatControls provider={provider} />
      {backgroundSelect}
      {fidelitySelect}
      {moderationSelect}
    </>;
  }
  return <>
    <label className="field"><span className="field-label">清晰度</span>{resolutionSelect}</label>
    <label className="field"><span className="field-label">画质</span>{qualitySelect}</label>
    <ImageFormatControls block provider={provider} />
    {backgroundSelect && <label className="field"><span className="field-label">背景</span>{backgroundSelect}</label>}
    {fidelitySelect && <label className="field"><span className="field-label">参考保真</span>{fidelitySelect}</label>}
    {moderationSelect && <label className="field"><span className="field-label">审核档位</span>{moderationSelect}</label>}
  </>;
}
