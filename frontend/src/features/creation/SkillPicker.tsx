import { useEffect, useRef, useState } from 'react';
import { Button, Dialog } from '../../components/studio-ui';
import { getVersion, listSkills, listVersions } from '../skills/api';
import { VersionDocument } from '../skills/presentation';
import { DOCUMENT_FIELDS, FIELD_LABELS, type SkillDocument, type SkillSnapshot as PersonalVersion, type SkillSummary } from '../skills/types';
import { useCreationScope } from './scope';
import type { SkillInput, SkillSnapshot } from './types';
import { Choice, creationError, Notice } from './ui';
import styles from './creation.module.css';
export function RuleDocument({ document }: { document: SkillDocument }) { return <div className={styles.grid}>{DOCUMENT_FIELDS.map(field => <section key={field}><h4>{FIELD_LABELS[field]}</h4><ul>{document[field].map((text, i) => <li key={i}>{text}</li>)}</ul></section>)}</div>; }
export function SkillPicker({ identity, onClose, onChoose }: { identity: string; onClose: () => void; onChoose: (input: SkillInput, version: SkillSnapshot) => void }) {
  const scope = useCreationScope(identity); const first = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState(1); const [items, setItems] = useState<SkillSummary[]>([]); const [hasMore, setHasMore] = useState(false);
  const [skill, setSkill] = useState<SkillSummary | null>(null); const [versionPage, setVersionPage] = useState(1); const [versions, setVersions] = useState<PersonalVersion[]>([]); const [versionsMore, setVersionsMore] = useState(false); const [selectedId, setSelectedId] = useState('');
  const [selected, setSelected] = useState<PersonalVersion | null>(null); const [loading, setLoading] = useState(false); const [error, setError] = useState(''); const [refresh, setRefresh] = useState(0);
  useEffect(() => { const request = scope.begin(); setLoading(true); setError(''); setItems([]); void listSkills(page, 'exclude', request.signal).then(data => { if (request.current()) { setItems(data.items); setHasMore(data.hasMore); } }).catch(e => { if (request.current()) setError(creationError(e)); }).finally(() => { request.finish(); if (request.current()) setLoading(false); }); return request.abort; }, [scope, page, refresh]);
  useEffect(() => {
    setSelected(null); setSelectedId(''); setVersions([]); if (!skill) return;
    const request = scope.begin(); setLoading(true); setError('');
    void listVersions(skill.id, versionPage, request.signal).then(data => { if (request.current()) { setVersions(data.items); setVersionsMore(data.hasMore); setSelectedId(data.items[0]?.id || ''); } }).catch(e => { if (request.current()) setError(creationError(e)); }).finally(() => { request.finish(); if (request.current()) setLoading(false); }); return request.abort;
  }, [scope, skill, versionPage, refresh]);
  useEffect(() => {
    setSelected(null); if (!skill || !selectedId) return;
    const request = scope.begin(); setError('');
    void getVersion(skill.id, selectedId, request.signal).then(data => { if (request.current() && data.id === selectedId && data.skillId === skill.id) setSelected(data); }).catch(e => { if (request.current()) setError(creationError(e)); }).finally(request.finish); return request.abort;
  }, [scope, skill, selectedId, refresh]);
  const close = () => { scope.invalidate(); onClose(); };
  return <Dialog open onOpenChange={open => { if (!open) close(); }} title="选择个人规则版本" description="只列出服务器授权当前所有者或管理员读取的个人规则。请选择明确版本并检查本次规则，不会自动跟随新版本。" size="lg" initialFocusRef={first}
    footer={<><Button variant="secondary" ref={first} onClick={close}>取消选择</Button><Button disabled={!selected || loading} onClick={() => { if (selected && scope.isCurrent()) { onChoose({ skillId: selected.skillId, versionId: selected.id }, { skillId: selected.skillId, versionId: selected.id, number: selected.number, name: selected.name, document: selected.document }); scope.invalidate(); } }}>使用此规则版本</Button></>}>
    <div className={styles.stack}>
      {error && <Notice error>{error}<Button variant="secondary" onClick={() => setRefresh(n => n + 1)}>重新读取规则</Button></Notice>}
      {loading && <p role="status">正在读取个人规则…</p>}
      <div className={styles.grid}>{items.map(item => <article key={item.id} className={styles.card}><h3>{item.name}</h3><p>{item.description}</p><p className={styles.code}>所有者：{item.ownerId}</p><Button variant="secondary" onClick={() => { setSelected(null); setSkill(item); setVersionPage(1); }}>查看版本：{item.name}</Button></article>)}</div>
      {!loading && !items.length && !error && <Notice>暂无可读个人规则；可不选规则继续保存。</Notice>}
      <nav className={styles.row} aria-label="个人规则分页"><Button variant="secondary" disabled={loading || page === 1} onClick={() => { setSkill(null); setPage(p => p - 1); }}>上一页规则</Button><span>第 {page} 页</span><Button variant="secondary" disabled={loading || !hasMore || page >= 100000} onClick={() => { setSkill(null); setPage(p => p + 1); }}>下一页规则</Button></nav>
      {skill && <section className={styles.stack}><Choice label="个人规则版本" value={selectedId} onChange={e => setSelectedId(e.target.value)}>{versions.map(version => <option key={version.id} value={version.id}>版本 {version.number} · {version.name}</option>)}</Choice>
        <nav className={styles.row} aria-label="规则版本分页"><Button variant="secondary" disabled={loading || versionPage === 1} onClick={() => setVersionPage(p => p - 1)}>上一页版本</Button><span>版本第 {versionPage} 页</span><Button variant="secondary" disabled={loading || !versionsMore || versionPage >= 100000} onClick={() => setVersionPage(p => p + 1)}>下一页版本</Button></nav>
        {selected ? <VersionDocument version={selected} /> : <p className={styles.muted}>选择并读取具体版本后才能使用。</p>}
      </section>}
    </div>
  </Dialog>;
}
