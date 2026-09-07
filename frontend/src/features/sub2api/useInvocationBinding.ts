import { useEffect, useRef, useState } from 'react';
import { useAdminStore } from '../../store';
import { bindInvocation, getInvocationCandidates, getInvocationState, InvocationRequestError,
  type InvocationCandidate, type InvocationCandidates, type InvocationView, type OnSub2ApiBound } from './invocationApi';

type Phase = 'state' | 'candidates' | 'binding' | null;
export const candidateIdentity = (candidate: InvocationCandidate) => `${candidate.userId}:${candidate.keyId}`;
export function candidateAvailable(candidate: InvocationCandidate): boolean {
  return candidate.available && candidate.status === 'active' && candidate.reason === null
    && (candidate.expiresAt === null || Date.parse(candidate.expiresAt) > Date.now());
}

export function useInvocationBinding({ disabled, onOpenChange, onBound }: {
  disabled: boolean;
  onOpenChange: (open: boolean) => void;
  onBound?: OnSub2ApiBound;
}) {
  const sessionToken = useAdminStore(state => state.token);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<InvocationView | null>(null);
  const [groupId, setGroupId] = useState<number | null>(null);
  const [metadata, setMetadata] = useState<InvocationCandidates | null>(null);
  const [selectedId, setSelectedId] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [phase, setPhase] = useState<Phase>(null);
  const [needsRead, setNeedsRead] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [discardAction, setDiscardAction] = useState<(() => void) | null>(null);
  const mounted = useRef(false);
  const lifetime = useRef(0);
  const active = useRef<{ controller: AbortController; phase: Phase } | null>(null);
  const callbacks = useRef({ onOpenChange, onBound });
  callbacks.current = { onOpenChange, onBound };
  const dirty = Boolean(selectedId || confirmed || replaceExisting);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  function clearSelection() {
    setSelectedId(''); setConfirmed(false); setReplaceExisting(false);
    dirtyRef.current = false;
  }
  function cancelRequest() {
    lifetime.current++;
    active.current?.controller.abort(); active.current = null; setPhase(null);
  }
  function close() {
    cancelRequest(); clearSelection(); setMetadata(null); setView(null); setGroupId(null);
    setNeedsRead(false); setError(''); setNotice(''); setDiscardAction(null);
    setOpen(false); callbacks.current.onOpenChange(false);
  }
  useEffect(() => {
    mounted.current = true;
    // Subscribe synchronously, not just by rendering token equality: A→B→A in one React batch
    // must permanently revoke the original request and any already-started refresh callback.
    const unsubscribe = useAdminStore.subscribe((next, previous) => {
      if (next.token !== previous.token) close();
    });
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current || active.current?.phase === 'binding') { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      mounted.current = false; lifetime.current++;
      active.current?.controller.abort(); active.current = null;
      unsubscribe(); window.removeEventListener('beforeunload', beforeUnload);
    };
  }, []);

  function begin(nextPhase: Phase) {
    // Ref ownership closes the same-event-loop double-click gap before controls re-render.
    if (!mounted.current || active.current || disabled || !sessionToken || useAdminStore.getState().token !== sessionToken) return null;
    const controller = new AbortController();
    const owner = { controller, phase: nextPhase };
    const epoch = lifetime.current;
    active.current = owner; setPhase(nextPhase); setError(''); setNotice('');
    const current = () => mounted.current && lifetime.current === epoch && active.current === owner
      && !controller.signal.aborted && useAdminStore.getState().token === sessionToken;
    return { signal: controller.signal, current,
      finish: () => { if (current()) { active.current = null; setPhase(null); } } };
  }
  function apply(snapshot: InvocationView, selectedGroup: number | null) {
    setView(snapshot); setGroupId(snapshot.groups.some(group => group.groupId === selectedGroup) ? selectedGroup : null);
    setMetadata(null); clearSelection(); setNeedsRead(false);
  }
  function fail(failure: unknown, writing: boolean) {
    setMetadata(null); clearSelection();
    if (failure instanceof InvocationRequestError && (failure.status === 409 || failure.status === 412)) {
      setNeedsRead(true); setError('配置或凭据已更新，请重新读取绑定状态、读取候选并重新确认；不会自动重试绑定。');
    } else if (writing) {
      // A timeout, cancellation or malformed success cannot prove that the server did not commit.
      setNeedsRead(true); setError('绑定结果未知，服务端可能已保存；不会自动重试。请重新读取绑定状态核对后，再决定是否重新选择并提交。');
    } else {
      setNeedsRead(true); setError('无法读取有效的绑定元数据，请重新读取绑定状态后继续；不会显示上游错误详情。');
    }
  }
  async function load() {
    const request = begin('state'); if (!request) return;
    setOpen(true); callbacks.current.onOpenChange(true);
    setMetadata(null); clearSelection(); setNeedsRead(true);
    try {
      const snapshot = await getInvocationState(request.signal);
      if (request.current()) apply(snapshot, groupId);
    } catch (failure) { if (request.current()) fail(failure, false); }
    finally { request.finish(); }
  }
  const group = view?.groups.find(group => group.groupId === groupId);
  const existingKeys = Boolean(group?.providers.some(provider => provider.apiKeyConfigured));
  // Binding is atomic for the whole imported group; replacement permission cannot bypass compatibility.
  const groupCompatible = Boolean(group && group.providers.length > 0 && group.providers.every(provider => provider.compatible));
  const editable = open && !disabled && phase === null && !needsRead && Boolean(view);
  const selected = metadata?.revision === view?.revision && metadata?.groupId === groupId
    ? metadata?.candidates.find(candidate => candidateIdentity(candidate) === selectedId) : undefined;
  const canBind = editable && groupCompatible && confirmed && Boolean(selected && candidateAvailable(selected));

  function guard(action: () => void) {
    if (active.current) return;
    if (dirtyRef.current) setDiscardAction(() => action);
    else action();
  }
  function changeGroup(id: number) {
    if (!editable || id === groupId || !view?.groups.some(group => group.groupId === id)) return;
    guard(() => { setGroupId(id); setMetadata(null); clearSelection(); setError(''); setNotice(''); });
  }
  async function readCandidates() {
    if (!editable || !group || !view) return;
    const request = begin('candidates'); if (!request) return;
    clearSelection(); setMetadata(null);
    try {
      const data = await getInvocationCandidates({ revision: view.revision, groupId: group.groupId }, request.signal);
      if (request.current()) setMetadata(data);
    } catch (failure) { if (request.current()) fail(failure, false); }
    finally { request.finish(); }
  }
  function choose(candidate: InvocationCandidate) {
    if (!editable || active.current || !candidateAvailable(candidate)) return;
    setSelectedId(candidateIdentity(candidate)); setConfirmed(false); dirtyRef.current = true; setNotice('');
  }
  async function bind() {
    if (!canBind || !view || !group || !selected || !candidateAvailable(selected)) return;
    const request = begin('binding'); if (!request) return;
    try {
      const result = await bindInvocation({ revision: view.revision, groupId: group.groupId, keyId: selected.keyId, userId: selected.userId,
        candidateRevision: selected.candidateRevision, confirmed: true, replaceExisting: existingKeys && replaceExisting }, request.signal);
      if (!request.current()) return;
      apply(result.view, group.groupId);
      setNotice(`本地绑定已保存，已更新 ${result.updatedProviders.length} 个供应商；调用能力未验证。同组后续导入可复用有效绑定，无需逐模型填写 Key。`);
      try { await callbacks.current.onBound?.(result, group.groupId, request.current); }
      catch { if (request.current()) setError('绑定已保存，但供应商列表刷新失败。请重新打开 API 配置核对；无需再次绑定。'); }
    } catch (failure) { if (request.current()) fail(failure, true); }
    finally { request.finish(); }
  }
  return { open, view, group, metadata, selectedId, confirmed, replaceExisting, existingKeys, phase, needsRead, notice, error,
    editable, canBind, groupCompatible, busy: phase !== null, dirty, discardAction,
    openEditor: () => { if (!open) void load(); },
    reload: () => guard(() => { void load(); }),
    closeEditor: () => guard(close),
    changeGroup, choose, bind,
    readCandidates: () => guard(() => { void readCandidates(); }),
    cancelRead: () => {
      if (active.current?.phase === 'binding') return;
      cancelRequest(); setMetadata(null); clearSelection(); setNotice('读取已取消；不会执行绑定。');
    },
    changeConfirmed: (value: boolean) => { if (editable && !active.current && selected && candidateAvailable(selected)) setConfirmed(value); },
    changeReplacement: (value: boolean) => { if (editable && !active.current && existingKeys) { setReplaceExisting(value); setConfirmed(false); } },
    continueEditing: () => setDiscardAction(null),
    discard: () => { const action = discardAction; setDiscardAction(null); clearSelection(); action?.(); },
  };
}
