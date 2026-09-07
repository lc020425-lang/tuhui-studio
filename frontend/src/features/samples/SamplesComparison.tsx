import { useCallback, useState } from 'react';
import { Button, Dialog } from '../../components/studio-ui';
import type { CreationScope } from '../creation/scope';
import { SamplePreview, resultKey } from './SamplePreview';
import type { SampleBatch, SampleJob } from './types';
import { SampleNotice } from './ui';
import styles from './samples.module.css';

export function SamplesComparison({ batch, job, scope, onClose }: { batch: SampleBatch; job: SampleJob; scope: CreationScope; onClose: () => void }) {
  const [accessible, setAccessible] = useState<Record<string, boolean>>({});
  const availability = useCallback((key: string, available: boolean) => setAccessible(previous => previous[key] === available ? previous : { ...previous, [key]: available }), []);
  // Deliberately has no WorkspaceView/refs prop and no 'latest version' fallback.
  const subjects = (batch.references ?? []).filter(reference => reference.role === 'product-subject');
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }} title="与生成时产品图对比" size="lg"
    description="只使用本轮不可变输入快照中的产品主体引用；不会使用工作区当前素材或最新版本替代。"
    footer={<Button variant="secondary" onClick={onClose}>关闭对比</Button>}>
    <div className={styles.stack}>
      <p className={styles.muted}>来源轮次：{batch.id} · 生成时输入版本 {batch.inputRevision} · {batch.stale ? '历史输入' : '本轮输入'}。此对比供人工核对，不保证绝对保真。</p>
      <div className={styles.grid}>
        <section className={styles.stack} aria-label="生成时产品图">
          <h3>生成时产品主体</h3>
          {!subjects.length && <SampleNotice>生成时产品图不可用：该批次没有可读取的产品主体快照引用。</SampleNotice>}
          {subjects.map((reference, index) => {
            const readable = reference.available && !!reference.previewPath && !!reference.contentPath;
            const preview = { assetId: reference.assetId, assetVersionId: reference.assetVersionId, previewPath: reference.previewPath!, contentPath: reference.contentPath! };
            return <article key={`${reference.assetId}:${reference.assetVersionId}:${index}`} className={styles.stack}>
              {readable ? <>{accessible[resultKey(preview)] && <h3>{reference.label}</h3>}<SamplePreview scope={scope} onAvailability={availability} label={`生成时产品图：${reference.label}`} unavailableLabel="生成时产品图不可用：确切历史版本无法读取，不会替换为最新版本。"
                result={preview} /></>
                : <SampleNotice>生成时产品图不可用：引用缺失或访问权限已撤销，标签和图片不予展示。</SampleNotice>}
            </article>;
          })}
        </section>
        <section className={styles.stack} aria-label="本轮结果图"><h3>本轮结果图 · 试样 {job.ordinal}</h3>
          {job.status === 'succeeded' && job.result ? <SamplePreview key={resultKey(job.result)} result={job.result} scope={scope} label="本轮结果图" /> : <SampleNotice>本轮结果图不可用。</SampleNotice>}
        </section>
      </div>
    </div>
  </Dialog>;
}
