import { useState } from 'react';
import { Button } from '../../components/studio-ui';
import type { DirectionContent, PlanningDirection, PlanningRunView, WorkspaceView } from './types';
import { Choice, Notice } from './ui';
import styles from './creation.module.css';
export const STATUS_LABELS = { running: '正在策划', succeeded: '策划完成', failed: '策划失败', interrupted: '策划已中断' };
export const SOURCE_LABELS = { platform: '平台规范', 'product-facts': '产品事实', requirements: '创作需求', skill: '个人规则' };
export function DirectionDetails({ content }: { content: DirectionContent }) {
  return <><dl>{([['palette', '色调'], ['background', '背景'], ['lighting', '光线'], ['composition', '构图'], ['purpose', '用途'], ['prompt', '提示词']] as const).map(([key, title]) => <div key={key} style={{ display: 'contents' }}><dt>{title}</dt><dd>{content[key]}</dd></div>)}</dl><div><strong>风险</strong>{content.risks.length ? <ul>{content.risks.map((risk, i) => <li key={i}>{risk}</li>)}</ul> : <p>未报告风险，采用前仍需人工核对。</p>}</div></>;
}
export function Directions({ workspace, blocked, onSelect, onEdit }: { workspace: WorkspaceView; blocked: boolean; onSelect: (run: PlanningRunView, direction: PlanningDirection) => void; onEdit: (run: PlanningRunView, direction: PlanningDirection) => void }) {
  const [runId, setRunId] = useState('');
  const selected = workspace.runs.find(run => run.id === runId) || workspace.runs[0];
  if (!selected) return <section className={styles.panel}><h2>文字方向</h2><p className={styles.muted}>尚无策划记录。请保存需求、主体素材和已配置模型后主动发起策划。</p></section>;
  const stale = selected.stale || selected.inputRevision !== workspace.inputRevision;
  const conflicts = selected.output?.conflicts || [];
  const allowed = !blocked && !stale && selected.status === 'succeeded' && !conflicts.length && !workspace.dependencyWarnings.length;
  return <section className={`${styles.panel} ${styles.stack}`} aria-label="文字方向">
    <h2>文字方向</h2>
    <Choice label="查看策划记录" value={selected.id} onChange={e => setRunId(e.target.value)}>{workspace.runs.map(run => <option key={run.id} value={run.id}>{STATUS_LABELS[run.status]} · 输入版本 {run.inputRevision} · {new Date(run.createdAt).toLocaleString('zh-CN')}</option>)}</Choice>
    <p className={styles.muted}>{STATUS_LABELS[selected.status]} · 输入版本 {selected.inputRevision} · {selected.modelSelection}</p>
    {stale && <Notice error>这是已过期的历史结果，只可回看，不能采用。请以当前已保存资料重新策划。</Notice>}
    {selected.status === 'running' && <Notice>服务器正在策划，刷新或重新打开可恢复记录。没有可报告的百分比进度。</Notice>}
    {(selected.status === 'failed' || selected.status === 'interrupted') && <Notice error>本次策划未完成，不会自动重试。请核对需求、权限和模型后手动决定是否新建请求。{selected.errorCode && <p>错误标识：{selected.errorCode}</p>}{selected.errorMessage && <p>{selected.errorMessage}</p>}</Notice>}
    {selected.output && <><p>{selected.output.summary}</p>{selected.output.warnings.map((warning, i) => <Notice key={i}>{warning}</Notice>)}
      {conflicts.map((conflict, i) => <Notice error key={i}><p>{conflict.message}</p><p>冲突来源：{conflict.sources.map(source => SOURCE_LABELS[source]).join('、')}</p><p>请返回创作需求解决冲突并保存，再发起新的策划。</p></Notice>)}
      <div className={styles.grid}>{selected.output.directions.map(direction => <article className={styles.card} key={direction.id}><h3>{direction.title}</h3><DirectionDetails content={direction} /><div className={styles.row}><Button disabled={!allowed} onClick={() => onSelect(selected, direction)}>采用此方向</Button><Button variant="secondary" disabled={!allowed} onClick={() => onEdit(selected, direction)}>编辑后采用</Button></div></article>)}</div>
    </>}
  </section>;
}
