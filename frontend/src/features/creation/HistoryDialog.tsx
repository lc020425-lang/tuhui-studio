import { useEffect, useRef, useState } from 'react';
import { Button, Dialog } from '../../components/studio-ui';
import { getPlan, listPlans } from './api';
import { STATUS_LABELS } from './Directions';
import { RuleDocument } from './SkillPicker';
import { useCreationScope } from './scope';
import type { PlanningRunView, PlanningSnapshot } from './types';
import { creationError, Notice } from './ui';
import styles from './creation.module.css';
export function HistoryDialog({ identity, schemeId, onClose, onView }: { identity: string; schemeId: string; onClose: () => void; onView: (run: PlanningRunView) => void }) {
  const scope = useCreationScope(identity); const first = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState(1); const [items, setItems] = useState<PlanningRunView[]>([]); const [hasMore, setHasMore] = useState(false); const [loading, setLoading] = useState(false); const [error, setError] = useState(''); const [refresh, setRefresh] = useState(0);
  const [selectedId, setSelectedId] = useState(''); const [detail, setDetail] = useState<{ run: PlanningRunView; snapshot: PlanningSnapshot } | null>(null);
  useEffect(() => { const request = scope.begin(); setItems([]); setLoading(true); setError(''); void listPlans(schemeId, page, request.signal).then(data => { if (request.current()) { setItems(data.items); setHasMore(data.hasMore); } }).catch(e => { if (request.current()) setError(creationError(e)); }).finally(() => { request.finish(); if (request.current()) setLoading(false); }); return request.abort; }, [scope, schemeId, page, refresh]);
  useEffect(() => {
    setDetail(null); if (!selectedId) return;
    const request = scope.begin(); setError(''); void getPlan(schemeId, selectedId, request.signal).then(data => { if (request.current() && data.run.id === selectedId && data.snapshot.schemeId === schemeId) setDetail(data); }).catch(e => { if (request.current()) setError(creationError(e)); }).finally(request.finish); return request.abort;
  }, [scope, schemeId, selectedId, refresh]);
  const close = () => { scope.invalidate(); onClose(); };
  const snapshot = detail?.run.id === selectedId ? detail.snapshot : null;
  return <Dialog open onOpenChange={open => { if (!open) close(); }} title="策划历史与输入快照" description="查询不会重复模型调用。历史快照只读；回看后仍须通过当前修订、权限及冲突校验才能采用。" size="lg" initialFocusRef={first}
    footer={<Button variant="secondary" ref={first} onClick={close}>关闭历史</Button>}>
    <div className={styles.stack}>
      {error && <Notice error>{error}<Button variant="secondary" onClick={() => setRefresh(n => n + 1)}>刷新历史</Button></Notice>}{loading && <p role="status">正在读取策划历史…</p>}
      {items.map(run => <article key={run.id} className={styles.card}><strong>{STATUS_LABELS[run.status]} · 输入版本 {run.inputRevision}{run.stale ? ' · 已过期' : ''}</strong><p className={styles.muted}>{new Date(run.createdAt).toLocaleString('zh-CN')} · {run.modelSelection}</p><code className={styles.code}>{run.id}</code><Button variant="secondary" onClick={() => setSelectedId(run.id)}>查看输入快照</Button></article>)}
      {!loading && !items.length && !error && <p>暂无策划历史。</p>}
      <nav className={styles.row} aria-label="策划历史分页"><Button variant="secondary" disabled={loading || page <= 1} onClick={() => { setSelectedId(''); setPage(p => p - 1); }}>上一页历史</Button><span>第 {page} 页</span><Button variant="secondary" disabled={loading || !hasMore || page >= 100000} onClick={() => { setSelectedId(''); setPage(p => p + 1); }}>下一页历史</Button></nav>
      {selectedId && !snapshot && !error && <p role="status">正在读取该次输入快照…</p>}
      {snapshot && detail && <section className={styles.stack} aria-label="本次输入快照"><h3>本次输入快照 · 版本 {snapshot.inputRevision}</h3>
        <p>项目：{snapshot.project.name} · 修订 {snapshot.project.revision}</p><pre className={styles.pre}>{JSON.stringify(snapshot.project.productRules, null, 2)}</pre>
        <p>平台：{snapshot.platform.name} · 规则版本 {snapshot.platform.rulesVersion}</p><pre className={styles.pre}>{JSON.stringify(snapshot.platform.rules, null, 2)}</pre>
        <h4>当次创作需求</h4><p className={styles.pre}>{snapshot.inputs.requirements}</p><h4>当次产品事实</h4><p className={styles.pre}>{snapshot.inputs.productFacts || '未填写'}</p>
        <p>规划模型：{snapshot.model.selection}</p>
        <h4>正式素材版本与本次用途</h4>{snapshot.materials.map((material, i) => <div key={material.referenceId || i} className={styles.card}><strong>{material.name}</strong><code className={styles.code}>素材版本：{material.assetVersionId} · 引用：{material.referenceId}</code><p>{material.role === 'product-subject' ? '产品主体（事实基准）' : material.role === 'product-detail' ? '产品细节（局部补充）' : '场景参考（不是产品事实）'}</p><p>{material.description || '未填写用途说明'}</p></div>)}
        <h4>当次个人规则</h4>{snapshot.skill ? 'available' in snapshot.skill && snapshot.skill.available === false ? <Notice>该次个人规则快照不可读取，仅保留版本标识。</Notice> : 'document' in snapshot.skill ? <><p>{snapshot.skill.name} · 版本 {snapshot.skill.number}</p><RuleDocument document={snapshot.skill.document} /></> : null : <p>未使用个人规则。</p>}
        <h4>规则优先关系</h4><ol>{snapshot.precedence.map((rule, i) => <li key={i}>{rule}</li>)}</ol>
        <Button variant="secondary" onClick={() => { if (scope.isCurrent()) { onView(detail.run); close(); } }}>回看此策划记录</Button>
      </section>}
    </div>
  </Dialog>;
}
