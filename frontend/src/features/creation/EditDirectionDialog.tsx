import { useRef, useState } from 'react';
import { Button, Dialog, Input, Textarea } from '../../components/studio-ui';
import type { DirectionContent, PlanningDirection } from './types';
import { Notice, useDiscardGuard } from './ui';
import styles from './creation.module.css';
export function EditDirectionDialog({ direction, onClose, onDirty, onAdopt }: { direction: PlanningDirection; onClose: () => void; onDirty: (dirty: boolean) => void; onAdopt: (content: DirectionContent) => Promise<boolean> }) {
  const original: DirectionContent = { title: direction.title, palette: direction.palette, background: direction.background, lighting: direction.lighting, composition: direction.composition, purpose: direction.purpose, prompt: direction.prompt, risks: [...direction.risks] };
  const [draft, setDraft] = useState(original); const [risks, setRisks] = useState(original.risks.join('\n')); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const locked = useRef(false); const titleRef = useRef<HTMLInputElement>(null); const guard = useDiscardGuard();
  const changed = JSON.stringify(draft) !== JSON.stringify(original) || risks !== original.risks.join('\n');
  const close = () => guard.request(changed, () => { onDirty(false); onClose(); });
  const riskLines = risks.split('\n').map(line => line.trim()).filter(Boolean);
  const limits = { title: 120, palette: 600, background: 1000, lighting: 600, composition: 1000, purpose: 600, prompt: 4000 };
  const valid = (Object.keys(limits) as Array<keyof typeof limits>).every(key => !!draft[key].trim() && draft[key].trim().length <= limits[key]) && riskLines.length <= 8 && riskLines.every(line => line.length <= 500);
  const save = async () => {
    if (locked.current || !valid) return; locked.current = true; setBusy(true); setError('');
    const success = await onAdopt({ ...draft, risks: riskLines });
    if (success) { onDirty(false); onClose(); } else { setError('方向未采用，请关闭对话框查看错误并刷新核对；编辑内容仍保留在此处。'); locked.current = false; setBusy(false); }
  };
  return <><Dialog open onOpenChange={open => { if (!open && !busy) close(); }} title="编辑方向后采用" description="保留原运行与原方向来源；保存将建立新的不可变方向选择，不修改历史策划。" size="lg" initialFocusRef={titleRef}
    footer={<><Button variant="secondary" disabled={busy} onClick={close}>取消编辑</Button><Button loading={busy} disabled={!valid} onClick={() => void save()}>保存并采用此方向</Button></>}>
    <div className={styles.stack}>{error && <Notice error>{error}</Notice>}<Input ref={titleRef} label="方向标题" maxLength={120} value={draft.title} disabled={busy} onChange={e => { setDraft({ ...draft, title: e.target.value }); onDirty(true); }} />
      {([['palette', '色调'], ['background', '背景'], ['lighting', '光线'], ['composition', '构图'], ['purpose', '用途'], ['prompt', '提示词']] as const).map(([key, label]) => <Textarea key={key} maxLength={limits[key]} label={label} value={draft[key]} disabled={busy} rows={key === 'prompt' ? 5 : 3} onChange={e => { setDraft({ ...draft, [key]: e.target.value }); onDirty(true); }} />)}
      <Textarea label="风险（每行一项）" description="最多 8 项，每项最多 500 个字符。" value={risks} disabled={busy} onChange={e => { setRisks(e.target.value); onDirty(true); }} />
    </div>
  </Dialog>{guard.dialog}</>;
}
