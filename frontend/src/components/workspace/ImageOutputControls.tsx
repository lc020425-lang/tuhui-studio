import { useEffect, useState } from 'react';
import { useGenerateStore } from '../../store';
import {
  imageQualityOptions,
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
const FORMAT_OPTIONS: Array<{ value: ImageOutputFormat; label: string }> = [
  { value: 'png', label: 'PNG' },
  { value: 'jpeg', label: 'JPEG' },
  { value: 'webp', label: 'WebP' },
];

/** 工作台与蒙版页共用格式控件，直接显示，不再折叠。 */
export function ImageFormatControls({ block = false }: { block?: boolean }) {
  const outputFormat = useGenerateStore(state => state.params.outputFormat);
  const compression = useGenerateStore(state => state.params.outputCompression);
  const activeTaskId = useGenerateStore(state => state.activeTaskId);
  const setParams = useGenerateStore(state => state.setParams);
  const [invalidDraft, setInvalidDraft] = useState<string | null>(null);
  useEffect(() => { setInvalidDraft(null); }, [activeTaskId]);

  const compressionVisible = outputFormat === 'jpeg' || outputFormat === 'webp';
  const changeFormat = (value: string) => {
    const next = (value || undefined) as ImageOutputFormat | undefined;
    setInvalidDraft(null);
    setParams({ outputFormat: next, ...(next === 'jpeg' || next === 'webp' ? {} : { outputCompression: undefined }) });
  };
  const changeCompression = (raw: string) => {
    const value = /^\d+$/.test(raw) ? Number(raw) : undefined;
    const valid = value !== undefined && value >= 0 && value <= 100;
    setInvalidDraft(raw !== '' && !valid ? raw : null);
    setParams({ outputCompression: valid ? value : undefined });
  };
  const formatSelect = <ParamSelect block={block} ariaLabel="输出格式" value={outputFormat || ''} onChange={changeFormat}>
    <option value="">{block ? '模型默认' : '格式：模型默认'}</option>
    {FORMAT_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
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
  </>;
}

/** 画质按模型能力提供，管理员配置只能进一步收窄。 */
export function ImageOutputControls({ labels = false, provider }: { labels?: boolean; provider?: PublicProvider }) {
  const model = useGenerateStore(state => state.params.model);
  const resolution = useGenerateStore(state => state.params.outputResolution);
  const quality = useGenerateStore(state => state.params.outputQuality);
  const setParams = useGenerateStore(state => state.setParams);
  const options = provider?.imageOptions?.[model];
  const qualityTokens = imageQualityOptions(provider, model);
  const validResolution = resolution && options?.resolutions.includes(resolution) ? resolution : undefined;
  const validQuality = quality && qualityTokens.includes(quality) ? quality : undefined;
  useEffect(() => {
    if (!provider?.models.includes(model)) return;
    if (resolution !== validResolution || quality !== validQuality) setParams({ outputResolution: validResolution, outputQuality: validQuality });
  }, [provider, model, resolution, quality, validResolution, validQuality, setParams]);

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

  if (!labels) return <>{resolutionSelect}{qualitySelect}<ImageFormatControls /></>;
  return <>
    <label className="field"><span className="field-label">清晰度</span>{resolutionSelect}</label>
    <label className="field"><span className="field-label">画质</span>{qualitySelect}</label>
    <ImageFormatControls block />
  </>;
}
