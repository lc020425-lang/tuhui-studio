import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Button, Dialog, EmptyState, ErrorState, LoadingState, Select, StudioUiScope } from '../../components/studio-ui';
import { useUserStore } from '../../store';
import { listMembers } from './api';
import type { Member, MemberPage } from './types';
import { responseStatus } from './presentation';
import { useRequestScope } from './useRequestScope';
import { listHandoffCandidates, listIdentityEvents, transferOwnership, type HandoffCandidate, type HandoffCompletion, type HandoffKind, type HandoffPage, type HandoffResult, type IdentityEvent } from './handoff-api';
import styles from './handoff.module.css';

const kinds: readonly HandoffKind[] = ['project', 'scheme', 'asset', 'skill'];
const kindLabels: Record<HandoffKind, string> = { project: '项目', scheme: '方案', asset: '资产', skill: 'Skill' };
const itemKey = ({ type, id }: { type: HandoffKind; id: string }) => `${type}:${id}`;
const shortId = (id: string) => id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isKind = (value: unknown): value is HandoffKind => kinds.includes(value as HandoffKind);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Session { token: string | null; epoch: number; current: () => boolean }

/** Observe every transition, including A→B→A within one React batch; never key only on a reused JWT. */
function useSessionBoundary(): Session {
  const [snapshot, setSnapshot] = useState(() => ({ token: useUserStore.getState().token, epoch: 0 }));
  const current = useRef(snapshot);
  useLayoutEffect(() => {
    const update = () => {
      const token = useUserStore.getState().token;
      if (token !== current.current.token) {
        const next = { token, epoch: current.current.epoch + 1 };
        current.current = next; setSnapshot(next);
      }
    };
    const unsubscribe = useUserStore.subscribe(update);
    update();
    return unsubscribe;
  }, []);
  const isCurrent = useCallback(() => current.current === snapshot && useUserStore.getState().token === snapshot.token, [snapshot]);
  return useMemo(() => ({ ...snapshot, current: isCurrent }), [snapshot, isCurrent]);
}

function useHandoffRequests(session: Session) {
  const begin = useRequestScope(session.token || undefined);
  return useCallback(() => {
    const request = begin();
    return { ...request, current: () => request.current() && session.current() };
  }, [begin, session]);
}

function readError(reason: unknown) {
  const status = responseStatus(reason);
  if (status === 401) return '登录已失效，请重新登录。';
  if (status === 403) return '仅管理员可以查看资源候选和交接审计记录。';
  if (status === 400 || status === 404) return '无法加载当前范围，请重新选择成员、资源类型或页码后重试。';
  return '暂时无法加载，请检查连接后重试。';
}

/** Match only known server messages; never display error bodies or Axios diagnostics. */
function transferError(reason: unknown): { message: string; uncertain: boolean } {
  const status = responseStatus(reason);
  let serverMessage: unknown;
  if (isRecord(reason) && isRecord(reason.response) && isRecord(reason.response.data)) serverMessage = reason.response.data.error;
  if (status === 409) {
    let explanation = '资源归属或交接范围已变化，请核对接收成员和所选范围。';
    if (serverMessage === 'Recipient cannot access the private parent scope; explicitly include necessary parents or cancel the handoff'
      || serverMessage === 'Recipient cannot access the private parent project; nothing transferred') {
      explanation = '接收者无法访问所选资源的私有父级。请显式选择必要的项目、方案和资源，或取消交接。';
    } else if (serverMessage === 'Private parent handoff would strand unselected content; select a coherent explicit scope or cancel') {
      explanation = '交接私有父级会使未选中的子资源失去原有访问范围。请调整为一致的显式范围，或取消交接。';
    } else if (serverMessage === 'Recipient must be an active member') {
      explanation = '接收成员已停用或不可用，请刷新成员列表并选择不同的已启用成员。';
    } else if (serverMessage === 'An object is unavailable or no longer belongs to the original owner; nothing transferred') {
      explanation = '所选资源不可用或归属已变化，请刷新候选并逐项核对。';
    }
    return { message: `${explanation}本次未转移任何资源，全部选择已保留；不会自动补选、共享或公开。`, uncertain: false };
  }
  if (status === 400 || status === 404) return { message: '交接未完成，请检查来源、接收成员及 1–100 项实际资源后重新审阅。选择已保留。', uncertain: false };
  if (status === 401 || status === 403) return { message: readError(reason), uncertain: false };
  return { message: '无法确认完整交接结果。请先刷新候选和审计记录核对，不要直接重复提交；选择已保留。', uncertain: true };
}

export interface HandoffManagementProps {
  /** Called only after confirmed complete success, never for a partial/uncertain or obsolete response. */
  onHandoffCompleted?: (result: HandoffCompletion) => void;
}

/** Main mounts this directly beside the other identity panels, outside legacy application-shell CSS. */
export function HandoffManagement({ onHandoffCompleted }: HandoffManagementProps = {}) {
  const session = useSessionBoundary();
  return <StudioUiScope className={styles.root}>
    {session.token ? <HandoffWorkspace key={session.epoch} session={session} onHandoffCompleted={onHandoffCompleted} />
      : <ErrorState title="需要登录" description="请重新登录管理员账号后进行所有权交接。" />}
  </StudioUiScope>;
}

interface Plan { from: Member; to: Member; items: HandoffCandidate[] }

function HandoffWorkspace({ session, onHandoffCompleted }: { session: Session } & HandoffManagementProps) {
  const [source, setSource] = useState<Member | null>(null);
  const [recipient, setRecipient] = useState<Member | null>(null);
  const [selection, setSelection] = useState(new Map<string, HandoffCandidate>());
  const selectionRef = useRef(selection);
  const [members, setMembers] = useState(new Map<string, string>());
  const [plan, setPlan] = useState<Plan | null>(null);
  const [notice, setNotice] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const sourceTrigger = useRef<HTMLButtonElement>(null);
  const reviewTrigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const rememberMembers = useCallback((rows: Member[]) => {
    setMembers(previous => { const next = new Map(previous); rows.forEach(row => next.set(row.id, row.username)); return next; });
    setSource(current => rows.find(row => row.id === current?.id) || current);
    setRecipient(current => rows.find(row => row.id === current?.id) || current);
  }, []);
  const replaceSelection = (next: Map<string, HandoffCandidate>) => { selectionRef.current = next; setSelection(next); };
  const toggle = (item: HandoffCandidate, selected: boolean) => {
    if (plan) return;
    const next = new Map(selectionRef.current);
    if (selected) {
      if (!next.has(itemKey(item)) && next.size >= 100) { setNotice('最多选择 100 项，请先移除资源再添加。'); return; }
      next.set(itemKey(item), item);
    } else next.delete(itemKey(item));
    replaceSelection(next);
  };
  const canReview = Boolean(source && recipient?.isActive && source.id !== recipient.id && selection.size > 0 && !uncertain);
  const selected = [...selection.values()];

  return <>
    <section className={styles.section} aria-label="所有权交接">
      <header><h2 className={styles.heading}>所有权交接</h2><p className={styles.help}>仅交接明确选择的资源。停用成员不会自动触发交接。</p></header>
      <p className={styles.notice}>原创建者、历史行为人与资源可见性保持不变。不会自动转移未选中的父级或子资源，也不会隐式共享或公开内容。</p>
      <div className={styles.owners}>
        <MemberPicker label="来源成员" selected={source} session={session} onMembers={rememberMembers} triggerRef={sourceTrigger} disabled={Boolean(plan)}
          onSelect={member => {
            if (source?.id !== member.id) { replaceSelection(new Map()); setPlan(null); setNotice(''); }
            setSource(member); if (recipient?.id === member.id) setRecipient(null);
          }} />
        <MemberPicker label="接收成员" selected={recipient} activeOnly excludedId={source?.id} session={session} onMembers={rememberMembers} disabled={Boolean(plan)} onSelect={setRecipient} />
      </div>
      {source ? <CandidatePicker key={source.id} ownerId={source.id} session={session} selection={selection} onToggle={toggle} disabled={Boolean(plan)} refresh={refresh} />
        : <EmptyState title="先选择来源成员" description="从服务端成员列表选择后，才会加载该成员实际可交接的资源。" />}
      <section role="region" aria-label="已选资源" className={styles.section}>
        <header className={styles.header}><h3 className={styles.subheading}>已选资源 {selection.size} / 100</h3><Button variant="secondary" disabled={!selection.size || Boolean(plan)} onClick={() => replaceSelection(new Map())}>清空选择</Button></header>
        {selected.length ? <ul className={styles.selectionList} tabIndex={0} aria-label="混合资源选择">
          {selected.map(item => <li className={styles.selectionItem} key={itemKey(item)}>
            <div className={styles.selectionName}><span className={styles.badge}>{kindLabels[item.type]}</span> <span>{item.name}</span><div className={styles.id} title={item.id}>{shortId(item.id)}</div></div>
            <Button variant="ghost" size="sm" disabled={Boolean(plan)} aria-label={`移除 ${kindLabels[item.type]} ${item.name}`} onClick={() => toggle(item, false)}>移除</Button>
          </li>)}
        </ul> : <p className={styles.help}>尚未选择资源。切换资源类型或翻页不会丢失选择；切换来源会清空。</p>}
        {selection.size >= 100 && <p className={styles.notice}>已达到 100 项上限。请先移除一项再选择其他资源。</p>}
      </section>
      {notice && <p role={uncertain ? 'alert' : 'status'} className={uncertain ? styles.error : styles.status}>{notice}</p>}
      {uncertain && <Button variant="secondary" onClick={() => { setUncertain(false); setNotice('请根据已核对的结果调整选择，再显式审阅和确认。'); }}>已核对记录，重新审阅</Button>}
      <div className={styles.actions}><Button ref={reviewTrigger} disabled={!canReview} onClick={() => {
        if (!canReview || !source || !recipient || !session.current()) return;
        returnFocus.current = reviewTrigger.current;
        setPlan({ from: source, to: recipient, items: [...selectionRef.current.values()] });
      }}>审阅交接</Button><p className={styles.help}>接收者必须是不同的已启用成员；提交时由服务端再次校验。</p></div>
    </section>
    <HandoffHistory session={session} names={members} refresh={refresh} />
    {plan && <ConfirmHandoff plan={plan} session={session} returnFocusRef={returnFocus}
      onClose={unknown => {
        if (unknown) {
          returnFocus.current = sourceTrigger.current; setUncertain(true);
          setNotice('无法确认已提交请求的结果。关闭窗口不会撤销服务端操作，请先刷新候选和审计记录核对，不要立即重试。');
        }
        setPlan(null);
      }}
      onCompleted={result => {
        returnFocus.current = sourceTrigger.current;
        replaceSelection(new Map()); setPlan(null); setUncertain(false); setNotice(`交接完成：${result.count} 项。`); setRefresh(value => value + 1);
        onHandoffCompleted?.({ success: true, eventId: result.eventId, count: result.count, fromUserId: plan.from.id, toUserId: plan.to.id });
      }} />}
  </>;
}

function MemberPicker({ label, selected, onSelect, session, onMembers, activeOnly, excludedId, disabled, triggerRef }: {
  label: string; selected: Member | null; onSelect: (member: Member) => void; session: Session; onMembers: (rows: Member[]) => void;
  activeOnly?: boolean; excludedId?: string; disabled?: boolean; triggerRef?: RefObject<HTMLButtonElement>;
}) {
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<MemberPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const start = useHandoffRequests(session);
  useEffect(() => {
    const request = start(); setLoading(true); setError('');
    listMembers(page, request.signal).then(result => {
      if (request.current()) { setData(result); onMembers(result.items); }
    }).catch(reason => { if (request.current()) { setError(readError(reason)); setData(null); } })
      .finally(() => { if (request.current()) setLoading(false); request.finish(); });
    return request.cancel;
  }, [page, refresh, start, onMembers]);
  const rows = selected && !data?.items.some(row => row.id === selected.id) ? [selected, ...(data?.items || [])] : data?.items || [];
  const invalid = selected && activeOnly && (!selected.isActive || selected.id === excludedId);
  return <section className={styles.picker} aria-label={`${label}选择`}>
    <Select ref={triggerRef} label={label} value={selected?.id || ''} disabled={disabled || loading || Boolean(error)}
      description={activeOnly ? '仅可选择不同的已启用成员。使用下方按钮翻页。' : '允许选择已停用成员作为来源。使用下方按钮翻页。'}
      error={invalid ? '接收成员必须不同且已启用，请重新选择。' : undefined}
      options={rows.map(row => ({ value: row.id, label: `${row.username}${row.isActive ? '' : '（已停用）'}`, disabled: activeOnly && (!row.isActive || row.id === excludedId) }))}
      onValueChange={id => { const row = rows.find(item => item.id === id); if (row && (!activeOnly || (row.isActive && row.id !== excludedId))) onSelect(row); }} />
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {loading && <p role="status" className={styles.help}>正在加载{label}…</p>}
    <div className={styles.pagination}>
      <Button size="sm" variant="secondary" aria-label={`${label}上一页`} disabled={disabled || loading || page <= 1} onClick={() => setPage(value => value - 1)}>上一页</Button>
      <span className={styles.help}>第 {page} 页</span>
      <Button size="sm" variant="secondary" aria-label={`${label}下一页`} disabled={disabled || loading || !data?.hasMore} onClick={() => setPage(value => value + 1)}>下一页</Button>
      <Button size="sm" variant="ghost" disabled={disabled || loading} onClick={() => setRefresh(value => value + 1)}>刷新{label}</Button>
    </div>
  </section>;
}

function CandidatePicker({ ownerId, session, selection, onToggle, disabled, refresh }: {
  ownerId: string; session: Session; selection: Map<string, HandoffCandidate>; onToggle: (item: HandoffCandidate, checked: boolean) => void; disabled: boolean; refresh: number;
}) {
  const [kind, setKind] = useState<HandoffKind>('project');
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<{ kind: HandoffKind; page: number; data: HandoffPage<HandoffCandidate> } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const start = useHandoffRequests(session);
  useEffect(() => {
    const request = start(); setLoading(true); setError('');
    listHandoffCandidates({ ownerId, kind, page }, request.signal).then(data => {
      if (request.current()) setResult({ kind, page, data });
    }).catch(reason => { if (request.current()) { setError(readError(reason)); setResult(null); } })
      .finally(() => { if (request.current()) setLoading(false); request.finish(); });
    return request.cancel;
  }, [ownerId, kind, page, reload, refresh, start]);
  const data = result?.kind === kind && result.page === page ? result.data : null;
  return <section className={styles.section} aria-label="候选资源">
    <header className={styles.header}><h3 className={styles.subheading}>选择实际资源</h3><Button variant="secondary" disabled={disabled || loading} onClick={() => setReload(value => value + 1)}>刷新候选</Button></header>
    <Select label="资源类型" value={kind} disabled={disabled} options={kinds.map(value => ({ value, label: kindLabels[value] }))}
      onValueChange={value => { if (isKind(value)) { setKind(value); setPage(1); } }} />
    {loading || (!data && !error) ? <LoadingState label="正在加载候选资源…" /> : error ? <ErrorState description={error} onRetry={() => setReload(value => value + 1)} /> : data && <>
      {!data.items.length ? <EmptyState title="本页没有可交接的资源" description="可切换类型或页码；已有选择不会被静默删除。" /> : <div className={styles.tableRegion} role="region" aria-label="候选资源列表" tabIndex={0}>
        <table className={styles.table} aria-label="候选资源列表"><thead><tr><th scope="col">选择</th><th scope="col">资源名称</th><th scope="col">关联范围</th><th scope="col">状态 / 修订号</th></tr></thead>
          <tbody>{data.items.map(item => <tr key={itemKey(item)}>
            <td><label className={styles.checkbox}><input type="checkbox" aria-label={`选择 ${kindLabels[item.type]} ${item.name}`} checked={selection.has(itemKey(item))}
              disabled={disabled || (!selection.has(itemKey(item)) && selection.size >= 100)} onChange={event => onToggle(item, event.target.checked)} /><span>{kindLabels[item.type]}</span></label></td>
            <td className={styles.name}>{item.name}<div className={styles.id} title={item.id}>{shortId(item.id)}</div></td>
            <td><ResourceContext item={item} /></td>
            <td>{item.archived ? '已归档' : '未归档'}<div className={styles.help}>{item.revision == null ? '不使用修订号' : `修订号 ${item.revision}`}</div></td>
          </tr>)}</tbody>
        </table>
      </div>}
      <nav className={styles.pagination} aria-label="候选资源分页"><span className={styles.help}>第 {data.page} 页 · 本页 {data.items.length} 项</span>
        <Button variant="secondary" disabled={disabled || page <= 1} aria-label="候选资源上一页" onClick={() => setPage(value => value - 1)}>上一页</Button>
        <Button variant="secondary" disabled={disabled || !data.hasMore} aria-label="候选资源下一页" onClick={() => setPage(value => value + 1)}>下一页</Button>
      </nav>
    </>}
  </section>;
}

function ResourceContext({ item }: { item: HandoffCandidate }) {
  return <div className={styles.help}>
    {item.projectId && <div>项目 <span title={item.projectId}>{shortId(item.projectId)}</span></div>}
    {item.schemeId && <div>方案 <span title={item.schemeId}>{shortId(item.schemeId)}</span></div>}
    {!item.projectId && !item.schemeId && '无父级关联'}
  </div>;
}

function KindCounts({ items }: { items: Array<{ type: HandoffKind }> }) {
  return <div className={styles.badges}>{kinds.map(kind => {
    const count = items.filter(item => item.type === kind).length;
    return count ? <span className={styles.badge} key={kind}>{kindLabels[kind]} {count}</span> : null;
  })}</div>;
}

function ConfirmHandoff({ plan, session, onClose, onCompleted, returnFocusRef }: {
  plan: Plan; session: Session; onClose: (uncertain: boolean) => void; onCompleted: (result: HandoffResult) => void; returnFocusRef: RefObject<HTMLElement>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const inFlight = useRef(false);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const start = useHandoffRequests(session);
  const pending = useRef<ReturnType<typeof start> | null>(null);
  const close = () => { pending.current?.cancel(); onClose(inFlight.current || uncertain); };
  async function confirm() {
    if (inFlight.current || uncertain || !session.current()) return;
    if (!plan.to.isActive || plan.from.id === plan.to.id || !plan.items.length || plan.items.length > 100) return;
    inFlight.current = true; setBusy(true); setError('');
    const request = start(); pending.current = request;
    try {
      const result = await transferOwnership({ fromUserId: plan.from.id, toUserId: plan.to.id, items: plan.items }, request.signal);
      if (!request.current()) return;
      if (result.success !== true || result.count !== plan.items.length || typeof result.eventId !== 'string' || !result.eventId) {
        setUncertain(true); setError('无法确认完整交接结果。请先刷新候选和审计记录核对，不要重复提交；全部选择已保留。'); return;
      }
      onCompleted(result);
    } catch (reason) {
      if (request.current()) { const result = transferError(reason); setError(result.message); setUncertain(result.uncertain); }
    } finally {
      inFlight.current = false; if (request.current()) setBusy(false); request.finish();
    }
  }
  return <Dialog open title="确认所有权交接" description="请逐项核对明确范围。服务端会在一个事务中校验并执行，不会自动补选资源。"
    onOpenChange={open => { if (!open) close(); }} initialFocusRef={cancelButton} returnFocusRef={returnFocusRef} size="lg"
    footer={<><Button ref={cancelButton} variant="secondary" onClick={close}>返回调整选择</Button><Button variant="danger" loading={busy} disabled={uncertain} onClick={confirm}>确认交接 {plan.items.length} 项</Button></>}>
    <div className={styles.confirm}>
      <dl className={styles.confirmOwners}><dt>来源成员</dt><dd>{plan.from.username}</dd><dt>接收成员</dt><dd>{plan.to.username}</dd></dl>
      <p className={styles.status}>共 {plan.items.length} 项，仅交接以下清单。</p><KindCounts items={plan.items} />
      <p className={styles.notice}>只修改所选资源的当前所有者，原创建者、历史行为人与可见性保持不变。不会自动转移未选父级或子资源，不会隐式共享或公开。私有层级不一致时整个请求失败，请显式调整选择，而不是放宽隐私。</p>
      <ul className={styles.confirmList} aria-label="确认资源清单">{plan.items.map(item => <li key={itemKey(item)} className={styles.confirmItem}>
        <span className={styles.badge}>{kindLabels[item.type]}</span> <span>{item.name}</span><div className={styles.id} title={item.id}>{shortId(item.id)}</div><ResourceContext item={item} />
      </li>)}</ul>
      {error && <p role="alert" className={styles.error}>{error}</p>}
    </div>
  </Dialog>;
}

// Map deliberately excludes Object.prototype keys from this display allowlist.
const eventLabels = new Map<string, string>([
  ['member.updated', '成员角色或状态变更'], ['password.changed', '成员修改密码'], ['password.reset', '管理员重置密码'],
  ['invitation.created', '邀请已创建'], ['invitation.revoked', '邀请已撤销'], ['invitation.accepted', '成员接受邀请'],
]);
function memberLabel(id: unknown, names: Map<string, string>) {
  if (typeof id !== 'string') return '成员信息未提供';
  return names.get(id) || (uuidPattern.test(id) ? `成员 ${shortId(id)}（姓名未加载）` : '成员信息未加载');
}

function EventSummary({ event, names }: { event: IdentityEvent; names: Map<string, string> }) {
  if (event.type !== 'ownership.transferred') return <span>{eventLabels.get(event.type) || '其他身份事件'}</span>;
  const detail = isRecord(event.detail) ? event.detail : {};
  const rawItems = detail.items;
  const validItems = Array.isArray(rawItems) && rawItems.length > 0 && rawItems.length <= 100
    && rawItems.every(item => isRecord(item) && isKind(item.type) && typeof item.id === 'string');
  return <div className={styles.auditSummary}><strong>所有权交接</strong>
    <span>{memberLabel(detail.fromUserId, names)} → {memberLabel(detail.toUserId, names)}</span>
    {validItems ? <KindCounts items={(rawItems as Array<{ type: HandoffKind }>).map(item => ({ type: item.type }))} /> : <span className={styles.help}>结构化详情不完整；未展开原始记录。</span>}
  </div>;
}

function EventTime({ value }: { value: string }) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? <time dateTime={date.toISOString()}>{date.toLocaleString('zh-CN', { hour12: false })}</time> : <span>时间未知</span>;
}

function HandoffHistory({ session, names, refresh }: { session: Session; names: Map<string, string>; refresh: number }) {
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [onlyHandoffs, setOnlyHandoffs] = useState(true);
  const [data, setData] = useState<HandoffPage<IdentityEvent> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const start = useHandoffRequests(session);
  useEffect(() => {
    const request = start(); setLoading(true); setError('');
    listIdentityEvents(page, request.signal).then(result => { if (request.current()) setData(result); })
      .catch(reason => { if (request.current()) { setData(null); setError(readError(reason)); } })
      .finally(() => { if (request.current()) setLoading(false); request.finish(); });
    return request.cancel;
  }, [page, reload, refresh, start]);
  const visible = data?.items.filter(event => !onlyHandoffs || event.type === 'ownership.transferred') || [];
  return <section role="region" aria-label="交接与审计记录" className={styles.section}>
    <header className={styles.header}><h2 className={styles.heading}>交接与审计记录</h2><Button variant="secondary" disabled={loading} onClick={() => setReload(value => value + 1)}>刷新审计记录</Button></header>
    <label className={styles.checkbox}><input type="checkbox" checked={onlyHandoffs} onChange={event => setOnlyHandoffs(event.target.checked)} />仅显示当前页的交接记录</label>
    <p className={styles.help}>此开关仅筛选当前已加载页；显示数量不是全部历史数量。可继续翻页查看其他记录。</p>
    {loading ? <LoadingState label="正在加载审计记录…" /> : error ? <ErrorState description={error} onRetry={() => setReload(value => value + 1)} /> : data && <>
      <p className={styles.help}>第 {data.page} 页 · 本页显示 {visible.length} 条（本页共 {data.items.length} 条身份事件）</p>
      {!visible.length ? <EmptyState title="本页没有符合筛选的记录" description="这不代表全部历史为空；可关闭本页筛选或继续翻页。" /> : <div className={styles.tableRegion} role="region" aria-label="本页审计列表" tabIndex={0}>
        <table className={styles.table} aria-label="本页审计列表"><thead><tr><th scope="col">时间</th><th scope="col">事件摘要</th><th scope="col">操作者</th><th scope="col">关联成员</th></tr></thead>
          <tbody>{visible.map(event => <tr key={event.id}>
            <td><EventTime value={event.createdAt} /></td><td className={styles.name}><EventSummary event={event} names={names} /></td>
            <td className={styles.name}>{memberLabel(event.actorId, names)}</td><td className={styles.name}>{memberLabel(event.subjectId, names)}</td>
          </tr>)}</tbody>
        </table>
      </div>}
      <nav className={styles.pagination} aria-label="审计记录分页">
        <Button variant="secondary" aria-label="审计记录上一页" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>上一页</Button>
        <Button variant="secondary" aria-label="审计记录下一页" disabled={!data.hasMore} onClick={() => setPage(value => value + 1)}>下一页</Button>
      </nav>
    </>}
  </section>;
}
