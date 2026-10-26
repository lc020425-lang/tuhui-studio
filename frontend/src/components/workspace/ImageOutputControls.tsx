import { useEffect } from 'react';
import { useGenerateStore } from '../../store';
import type { ImageOutputQuality, ImageOutputResolution, PublicProvider } from '../../api';
import { ParamSelect } from './ParamSelect';

const QUALITY_LABELS: Record<ImageOutputQuality, string> = { low: '低画质', medium: '中画质', high: '高画质', standard: '标准画质', hd: '高清画质' };

/** Each model only exposes the options explicitly enabled by its administrator. */
export function ImageOutputControls({ labels = false, provider }: { labels?: boolean; provider?: PublicProvider }) {
  const model = useGenerateStore(state => state.params.model);
  const resolution = useGenerateStore(state => state.params.outputResolution);
  const quality = useGenerateStore(state => state.params.outputQuality);
  const setParams = useGenerateStore(state => state.setParams);
  const options = provider?.imageOptions?.[model];
  const validResolution = resolution && options?.resolutions.includes(resolution) ? resolution : undefined;
  const validQuality = quality && options?.qualities.includes(quality) ? quality : undefined;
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
    <ParamSelect block={labels} ariaLabel="画质" value={validQuality || ''} disabled={!options?.qualities.length}
      onChange={value => { if (!value || options?.qualities.includes(value as ImageOutputQuality)) setParams({ outputQuality: (value || undefined) as ImageOutputQuality | undefined }); }}>
      <option value="">{labels ? '模型默认' : '画质：模型默认'}</option>
      {options?.qualities.map(value => <option key={value} value={value}>{QUALITY_LABELS[value]}</option>)}
    </ParamSelect>
  );
  if (!labels) return <>{resolutionSelect}{qualitySelect}</>;
  return <>
    <label className="field"><span className="field-label">清晰度</span>{resolutionSelect}</label>
    <label className="field"><span className="field-label">画质</span>{qualitySelect}</label>
  </>;
}
