import { useChatAttachments } from '../hooks/useChatAttachments';
import { useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { FolderOpen, MessageSquare, PencilLine, PanelLeft, PanelRightClose, Plus, Settings2, Trash2, X } from 'lucide-react';
import { Dialog } from '../components/common/Dialog';
import type { AgentBranchMode } from '../api/agent';
import { useUserStore } from '../store';
import { ImageLightbox } from '../components/common/ImageLightbox';
import { PageToolbar } from '../components/layout/PageToolbar';
import { AgentComposer } from '../components/agent/AgentComposer';
import { AgentModelSettings } from '../components/agent/AgentModelSettings';
import { AgentMessageList, AGENT_EXAMPLES } from '../components/agent/AgentMessageList';
import { AgentFileSpace } from '../components/agent/AgentFileSpace';
import { ModuleDrawer } from '../components/common/ModuleDrawer';
import { agentFileLinks } from '../services/agentResources';
import { subscribeTrayInject } from '../services/assetTray';
import { toReferenceDataUrl } from '../services/referenceImages';
import { useAgentStore, type AgentComposerDraft } from '../store/agentStore';

/**
 * 「AI 助手」页：居中对话、按需展开的会话抽屉和右侧文件空间。
 *
 * 所有状态在 `useAgentStore`，本组件只做布局与交互编排。
 * 会话选择放在 URL（`?session=`），刷新页面能回到同一条会话。
 */
export function AgentPage() {
  const { queue: attachments } = useChatAttachments();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeSessionId = searchParams.get('session');
  const location = useLocation();

  const sessions = useAgentStore(state => state.sessions);
  const sessionsLoaded = useAgentStore(state => state.sessionsLoaded);
  const session = useAgentStore(state => state.session);
  const messages = useAgentStore(state => state.messages);
  const olderCursor = useAgentStore(state => state.olderCursor);
  const loadOlder = useAgentStore(state => state.loadOlder);
  const detailLoading = useAgentStore(state => state.detailLoading);
  const models = useAgentStore(state => state.models);
  const modelsLoaded = useAgentStore(state => state.modelsLoaded);
  const modelsError = useAgentStore(state => state.modelsError);
  const selectedModel = useAgentStore(state => state.selectedModel);
  const defaultModel = useAgentStore(state => state.defaultModel);
  const defaultImageModel = useAgentStore(state => state.defaultImageModel);
  const imageModels = useAgentStore(state => state.imageModels);
  const selectedImageModel = useAgentStore(state => state.selectedImageModel);
  const imageModelsError = useAgentStore(state => state.imageModelsError);
  const selectImageModel = useAgentStore(state => state.selectImageModel);
  const streamingMessageId = useAgentStore(state => state.streamingMessageId);
  const error = useAgentStore(state => state.error);

  const loadModels = useAgentStore(state => state.loadModels);
  const loadSessions = useAgentStore(state => state.loadSessions);
  const openSession = useAgentStore(state => state.openSession);
  const renameSession = useAgentStore(state => state.renameSession);
  const removeSession = useAgentStore(state => state.removeSession);
  const selectModel = useAgentStore(state => state.selectModel);
  const send = useAgentStore(state => state.send);
  const stop = useAgentStore(state => state.stop);
  const observeSession = useAgentStore(state => state.observeSession);
  const detach = useAgentStore(state => state.detach);
  const clearError = useAgentStore(state => state.clearError);

  const [modelSettingsOpen, setModelSettingsOpen] = useState(false);
  const modelSettingsButtonRef = useRef<HTMLButtonElement>(null);
  const identity = useUserStore(state => `${state.userId || ''}:${state.token || ''}`);
  const drafts = useAgentStore(state => state.drafts);
  const setDraft = useAgentStore(state => state.setDraft);
  const recoveryAction = useAgentStore(state => state.recoveryAction);
  const prepareRecovery = useAgentStore(state => state.prepareRecovery);
  const confirmRecovery = useAgentStore(state => state.confirmRecovery);
  const closeRecovery = useAgentStore(state => state.closeRecovery);
  const applyMessageAction = useAgentStore(state => state.applyMessageAction);
  const [editing, setEditing] = useState<{ identity: string; sessionId: string | null; messageId: string } | null>(null);
  const editingMessageId = editing?.identity === identity && editing.sessionId === activeSessionId ? editing.messageId : null;
  const messageActionPending = useRef(false);
  const draftKey = activeSessionId || 'new';
  const draft = drafts[draftKey];
  const text = draft?.content || '';
  const recoveryAttachments = useMemo(() => draft?.attachments ?? [], [draft?.attachments]);
  const setText = (content: string) => setDraft(activeSessionId, { ...draft, content, attachments: recoveryAttachments });
  const currentIdentity = useRef(identity);
  useLayoutEffect(() => { currentIdentity.current = identity; }, [identity]);
  const previousDraftKey = useRef(draftKey);
  const previousIdentity = useRef(identity);
  const branchBusy = Boolean(recoveryAction);
  const branchCreating = recoveryAction?.phase === 'creating';
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [filesOpen, setFilesOpen] = useState(false);
  const [resourceMessageId, setResourceMessageId] = useState<string | null>(null);
  const [prevActiveSessionId, setPrevActiveSessionId] = useState(activeSessionId);
  const [narrow, setNarrow] = useState(() => !window.matchMedia?.('(min-width: 1024px)').matches);
  const filesOpenedForSession = useRef<string | null>(null);
  if (activeSessionId !== prevActiveSessionId) {
    setPrevActiveSessionId(activeSessionId);
    setFilesOpen(false);
    setModelSettingsOpen(false);
    setPreviewUrl(null);
    setResourceMessageId(null);
    setTitleDraft(null);
  }
  const resourceCount = useMemo(() => messages.reduce((sum, message) => sum + message.images.length + agentFileLinks(message).length + (message.attachments?.length || 0), 0), [messages]);
  const emptyConversation = messages.length === 0 && !detailLoading;

  useEffect(() => {
    if (previousIdentity.current !== identity) {
      previousIdentity.current = identity;
      previousDraftKey.current = draftKey;
      attachments.clear();
      return;
    }
    if (previousDraftKey.current === draftKey) return;
    const previousKey = previousDraftKey.current;
    const ready = attachments.ready;
    if (ready.length) {
      const previous = useAgentStore.getState().drafts[previousKey];
      const merged = [...new Map([...(previous?.attachments || []), ...ready].map(file => [file.id, file])).values()];
      setDraft(previousKey === 'new' ? null : previousKey, { ...previous, content: previous?.content || '', attachments: merged });
    }
    attachments.clear();
    previousDraftKey.current = draftKey;
  }, [draftKey, identity, attachments, setDraft]);

  useEffect(() => {
    const query = window.matchMedia?.('(min-width: 1024px)');
    if (!query) return;
    const update = () => setNarrow(!query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    filesOpenedForSession.current = null;
  }, [activeSessionId]);
  useEffect(() => {
    if (!narrow && session?.id === activeSessionId && resourceCount > 0 && filesOpenedForSession.current !== activeSessionId) {
      filesOpenedForSession.current = activeSessionId;
      queueMicrotask(() => setFilesOpen(true));
    }
  }, [activeSessionId, session?.id, narrow, resourceCount]);
  useEffect(() => {
    if (filesOpen && resourceMessageId) document.getElementById('agent-resource-' + resourceMessageId)?.scrollIntoView?.({ block: 'nearest' });
  }, [filesOpen, resourceMessageId]);
  useEffect(() => {
    const source = (location.state as { sourceTask?: { sourceRef?: { messageId?: string } } } | null)?.sourceTask?.sourceRef;
    if (!source?.messageId || detailLoading) return;
    const element = document.getElementById('agent-message-' + source.messageId);
    element?.scrollIntoView?.({ block: 'center' });
    if (messages.some(message => message.id === source.messageId && message.images.length)) {
      queueMicrotask(() => {
        setResourceMessageId(source.messageId!);
        setFilesOpen(true);
      });
    }
  }, [location.key, location.state, detailLoading, messages]);
  const revealFiles = (messageId?: string) => {
    setSessionsOpen(false);
    setResourceMessageId(messageId || null);
    setFilesOpen(true);
  };

  useEffect(() => { void loadModels(); }, [loadModels]);
  useEffect(() => { void loadSessions(); }, [loadSessions]);

  // URL 是会话选择的唯一真相，刷新/前进后退都能复原。
  useEffect(() => {
    void openSession(activeSessionId);
  }, [activeSessionId, openSession]);

  useEffect(() => observeSession(activeSessionId), [activeSessionId, observeSession]);
  useEffect(() => () => detach(), [detach]);

  useEffect(
    () =>
      subscribeTrayInject(injected => {
        const imgs = injected.filter(item => item.kind === 'image');
        if (!imgs.length) return;
        void (async () => {
          try {
            const files = await Promise.all(
              imgs.slice(0, 4).map(async (entry, idx) => {
                const dataUrl = await toReferenceDataUrl(entry.url);
                const res = await fetch(dataUrl);
                const blob = await res.blob();
                const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/jpeg' ? 'jpg' : 'png';
                return new File([blob], `tray-ref-${idx + 1}.${ext}`, { type: blob.type || 'image/png' });
              }),
            );
            attachments.add(files);
            toast.success(`已将 ${files.length} 张托盘素材作为对话附件上传`);
          } catch (err) {
            toast.error(err instanceof Error ? err.message : '托盘素材转附件失败');
          }
        })();
      }),
    [attachments],
  );

  const openSessionAndClose = useCallback((id: string) => {
    if (id !== activeSessionId) {
      if (attachments.blocked && !window.confirm('尚有未完成的附件上传；切换会停止这些上传，已输入文字和已上传附件会保留。继续切换？')) return;
      setSearchParams({ session: id });
    }
    setSessionsOpen(false);
  }, [activeSessionId, setSearchParams, attachments]);

  const startNewSession = useCallback(() => {
    if (attachments.blocked && !window.confirm('尚有未完成的附件上传；新建对话会停止这些上传，文字和已上传附件会保留。继续？')) return;
    setSearchParams({});
    setModelSettingsOpen(false);
    setSessionsOpen(false);
    setFilesOpen(false);
    setResourceMessageId(null);
    setPreviewUrl(null);
  }, [setSearchParams, attachments]);

  const handleSend = useCallback(() => {
    const content = text.trim();
    const files = [...new Map([...recoveryAttachments, ...attachments.ready].map(file => [file.id, file])).values()];
    if ((!content && !files.length) || files.length > 4 || attachments.blocked || streamingMessageId || branchBusy) return;
    const account = identity;
    let submittedSession = activeSessionId;
    void send(content, id => {
      if (currentIdentity.current !== account) return;
      submittedSession = id;
      if (!activeSessionId) {
        const store = useAgentStore.getState();
        const currentDraft = store.drafts.new;
        if (!store.drafts[id]) store.setDraft(id, { ...currentDraft, content: currentDraft?.content || text, attachments: files });
      }
      setSearchParams({ session: id }, { replace: true });
    }, files, () => {
      if (currentIdentity.current !== account) return;
      const ids = new Set(files.map(file => file.id));
      const store = useAgentStore.getState();
      for (const key of new Set([activeSessionId || 'new', submittedSession || 'new'])) {
        const current = store.drafts[key];
        if (current) store.setDraft(key === 'new' ? null : key, { ...current, content: current.content.trim() === content ? '' : current.content, attachments: current.attachments.filter(file => !ids.has(file.id)), retry: false });
      }
      attachments.consume([...ids]);
    });
  }, [send, setSearchParams, streamingMessageId, text, attachments, recoveryAttachments, branchBusy, identity, activeSessionId]);

  const startEditing = (messageId: string) => {
    if (branchBusy || streamingMessageId || !activeSessionId) return;
    clearError();
    setEditing({ identity, sessionId: activeSessionId, messageId });
  };
  const cancelEditing = () => {
    if (branchBusy) return;
    setEditing(null);
    window.requestAnimationFrame(() => document.getElementById('agent-message-' + editingMessageId)?.querySelector<HTMLButtonElement>('[aria-label="编辑消息"]')?.focus({ preventScroll: true }));
  };
  const submitEdit = async (messageId: string, editedDraft: AgentComposerDraft) => {
    if (messageActionPending.current || !modelsLoaded || modelsMissing) throw new Error('当前暂时无法发送，请检查模型配置。');
    if (attachments.blocked) throw new Error('请先完成或移除输入框中尚未上传成功的附件。');
    messageActionPending.current = true;
    const account = identity;
    try {
      const id = await applyMessageAction(messageId, 'edit', editedDraft, next => {
        if (currentIdentity.current === account) setSearchParams({ session: next });
      });
      if (!id && currentIdentity.current === account) throw new Error(useAgentStore.getState().error || '未能发送，修改内容已保留，请重试。');
      if (id && currentIdentity.current === account) setEditing(null);
    } finally { messageActionPending.current = false; }
  };
  const handleRecovery = (messageId: string, mode: AgentBranchMode) => {
    if (attachments.blocked) { window.alert('请先完成或移除尚未上传成功的附件；当前草稿不会被覆盖。'); return; }
    if (mode === 'edit') { startEditing(messageId); return; }
    if (mode === 'retry') { void prepareRecovery(messageId, mode); return; }
    if (messageActionPending.current || branchBusy || editingMessageId) return;
    const account = identity;
    messageActionPending.current = true;
    void applyMessageAction(messageId, 'continue', undefined, next => {
      if (currentIdentity.current === account) setSearchParams({ session: next });
    }).finally(() => { messageActionPending.current = false; });
  };
  const createRecoveryBranch = async () => {
    const account = identity;
    const id = await confirmRecovery();
    if (id && currentIdentity.current === account && useAgentStore.getState().activeSessionId === id) setSearchParams({ session: id });
  };

  const handleRemove = useCallback(async (id: string, title: string) => {
    if (!window.confirm(`删除会话「${title || '未命名对话'}」？已生成的图片仍保留在图库中。`)) return;
    await removeSession(id);
    if (id === activeSessionId) setSearchParams({}, { replace: true });
  }, [activeSessionId, removeSession, setSearchParams]);

  const saveTitle = useCallback(async () => {
    if (titleDraft === null) return;
    const next = titleDraft;
    setTitleDraft(null);
    await renameSession(next);
  }, [renameSession, titleDraft]);

  const modelsMissing = modelsLoaded && models.length === 0;
  const streaming = Boolean(streamingMessageId);

  const sessionList = (
    <div className="agent-sessions-inner">
      <div className="agent-sessions-header">
        <span className="section-title">最近对话</span>
        {sessionsLoaded && sessions.length > 0 && <span className="tabular text-[11px] text-[var(--fg-subtle)]">{sessions.length}</span>}
      </div>
      <div className="agent-sessions-list">
        {!sessionsLoaded && (
          <div className="flex justify-center py-6"><span className="spinner" role="status" aria-label="加载对话列表" /></div>
        )}
        {sessionsLoaded && sessions.length === 0 && (
          <p className="px-2.5 py-3 text-xs leading-5 text-[var(--fg-subtle)]">还没有对话，说句话就会出现在这里。</p>
        )}
        {sessions.map(item => {
          const active = item.id === activeSessionId;
          return (
            <div key={item.id} className={'agent-session' + (active ? ' active' : '')}>
              <button type="button" onClick={() => openSessionAndClose(item.id)} className="agent-session-open" aria-current={active ? 'page' : undefined}>
                <span className="agent-session-title">{item.title || '未命名对话'}</span>
                <span className="agent-session-preview">{item.lastMessagePreview || `${item.messageCount} 条消息`}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleRemove(item.id, item.title)}
                className="icon-btn icon-btn-sm icon-btn-danger agent-session-delete"
                aria-label={`删除会话 ${item.title || '未命名对话'}`}
              >
                <Trash2 size={13} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className={'agent-page' + (filesOpen && !narrow ? ' has-files' : '')}>
      <PageToolbar>
        <div className="agent-toolbar">
          <button type="button" className="btn-quiet btn-sm agent-history-trigger" onClick={() => { setSessionsOpen(true); if (narrow) setFilesOpen(false); }} aria-label="我的对话" aria-expanded={sessionsOpen} aria-controls="agent-conversations" title="我的对话"><PanelLeft size={17} /><span>我的对话</span></button>
          <div className="agent-toolbar-title">
            {session && titleDraft !== null ? (
              <input
                autoFocus
                className="input-field h-8 min-h-0 py-0 text-sm font-semibold"
                value={titleDraft}
                maxLength={80}
                aria-label="对话名称"
                onChange={event => setTitleDraft(event.target.value)}
                onBlur={() => void saveTitle()}
                onKeyDown={event => {
                  if (event.key === 'Enter') { event.preventDefault(); void saveTitle(); }
                  if (event.key === 'Escape') setTitleDraft(null);
                }}
              />
            ) : (
              <>
                <span className="agent-toolbar-name" title={session?.title || '新对话'}>{session?.title || '新对话'}</span>
                {session && (
                  <button type="button" className="icon-btn icon-btn-sm" onClick={() => setTitleDraft(session.title)} aria-label="重命名对话" title="重命名">
                    <PencilLine size={14} />
                  </button>
                )}
              </>
            )}
          </div>
          <button type="button" className="icon-btn" onClick={startNewSession} aria-label="新对话" title="新对话">
            <Plus size={17} />
          </button>
          <button type="button" className={'btn-quiet btn-sm agent-files-trigger' + (filesOpen ? ' is-active' : '')} onClick={() => filesOpen ? setFilesOpen(false) : revealFiles()} aria-label="文件空间" aria-expanded={filesOpen} aria-controls="agent-files" title="文件空间"><FolderOpen size={17} /><span>文件空间</span>{resourceCount > 0 && <span className="badge tabular">{resourceCount}</span>}</button>
          <button ref={modelSettingsButtonRef} type="button" className={'icon-btn agent-settings-trigger' + (modelSettingsOpen ? ' is-active' : '')} onClick={() => { setModelSettingsOpen(open => !open); setSessionsOpen(false); if (narrow) setFilesOpen(false); }} aria-label="模型设置" title="模型设置" aria-expanded={modelSettingsOpen} aria-haspopup="dialog" aria-controls="agent-model-settings"><Settings2 size={18} /></button>
        </div>
      </PageToolbar>
      <AgentModelSettings
        open={modelSettingsOpen}
        anchorRef={modelSettingsButtonRef}
        onClose={() => setModelSettingsOpen(false)}
        models={models}
        model={selectedModel}
        defaultModel={defaultModel}
        imageModels={imageModels}
        imageModel={selectedImageModel}
        defaultImageModel={defaultImageModel}
        loading={!modelsLoaded}
        streaming={streaming}
        modelsError={modelsError}
        imageModelsError={imageModelsError}
        onModelChange={value => void selectModel(value)}
        onImageModelChange={selectImageModel}
        onReloadModels={() => void loadModels()}
      />

      <ModuleDrawer open={sessionsOpen} onClose={() => setSessionsOpen(false)} title="我的对话" id="agent-conversations" actions={<button type="button" className="icon-btn" onClick={startNewSession} aria-label="新对话"><Plus size={17} /></button>}>
        {sessionList}
      </ModuleDrawer>

      <section className={'agent-chat' + (emptyConversation ? ' is-empty' : '')} aria-label="AI 对话">
        {session?.branch && session.id === activeSessionId && <div className="agent-branch-banner" role="status"><div><p>{session.branch.mode === 'edit' ? '已编辑消息，原对话已保留。' : '已从助手回复创建新对话。'}</p>{session.branch.hasSourceImages && <p>历史图片保留在原会话，未重新提交图片任务。</p>}</div><button type="button" className="btn-quiet btn-sm" disabled={branchBusy} onClick={() => openSessionAndClose(session.branch!.sourceSessionId)}>返回原会话</button></div>}
        {recoveryAction && recoveryAction.mode !== 'edit' && ['checking', 'creating'].includes(recoveryAction.phase) && <p role="status" className="agent-recovery-checking">{recoveryAction.mode === 'retry' ? '正在核对原会话状态，尚未创建分支…' : '正在创建新对话…'}</p>}
        {error && !editingMessageId && (
          <div className="agent-error">
            <p role="alert" className="min-w-0 flex-1 break-words">{error}</p>
            <button type="button" className="icon-btn icon-btn-sm" onClick={clearError} aria-label="关闭错误提示">
              <X size={14} />
            </button>
          </div>
        )}

        <div className="agent-messages">
          {olderCursor != null && <button type="button" className="btn-quiet btn-sm" disabled={detailLoading} onClick={()=>void loadOlder()}>加载较早消息</button>}
          <AgentMessageList
            messages={messages}
            loading={detailLoading}
            modelsMissing={modelsMissing}
            onOpenFiles={revealFiles}
            onRecover={handleRecovery}
            editingMessageId={editingMessageId}
            onEdit={startEditing}
            onCancelEdit={cancelEditing}
            onSubmitEdit={submitEdit}
            recoveryBusy={branchBusy}
            running={streaming}
          />
        </div>

        <footer className="agent-dock">
          {modelsError && modelsMissing && (
            <p className="composer-hint mb-2 mt-0">{modelsError}</p>
          )}
          <AgentComposer
            attachments={attachments}
            recoveryAttachments={recoveryAttachments}
            onRemoveRecoveryAttachment={id => setDraft(activeSessionId, { ...draft, content: text, attachments: recoveryAttachments.filter(file => file.id !== id) })}
            retryDraft={draft?.retry}
            actionBusy={branchBusy || Boolean(editingMessageId)}
            text={text}
            onTextChange={setText}
            modelsLoading={!modelsLoaded}
            streaming={streaming}
            disabled={!modelsLoaded || modelsMissing}
            onSend={handleSend}
            onStop={() => void stop()}
          />
        </footer>
        {emptyConversation && !modelsMissing && <div className="agent-examples" aria-label="示例问题">{AGENT_EXAMPLES.map((example, index) => <button key={example} type="button" className="agent-example" onClick={() => setText(example)}><MessageSquare size={14} /><span>{['白底产品图', '场景种草图', '优化提示词', '视频分镜策划'][index] || '创意灵感'}</span></button>)}</div>}
      </section>

      {filesOpen && !narrow && <aside id="agent-files" className="agent-files" aria-label="文件空间" onKeyDown={event => { if (event.key === 'Escape' && !previewUrl) setFilesOpen(false); }}>
        <header className="agent-files-header"><FolderOpen size={18} /><h2>文件空间</h2><span className="badge tabular">{resourceCount}</span><button type="button" className="icon-btn" onClick={() => setFilesOpen(false)} aria-label="收起文件空间" title="收起文件空间"><PanelRightClose size={18} /></button></header>
        <AgentFileSpace messages={messages} onPreview={setPreviewUrl} />
      </aside>}
      <ModuleDrawer open={filesOpen && narrow} onClose={() => setFilesOpen(false)} title="文件空间" id="agent-files" side="right" suspended={Boolean(previewUrl)}>
        <AgentFileSpace messages={messages} onPreview={setPreviewUrl} />
      </ModuleDrawer>

      <Dialog open={Boolean(recoveryAction?.mode === 'retry' && recoveryAction.phase !== 'checking')} onClose={closeRecovery} title="保留原记录并创建重试分支" size="sm" footer={<div className="agent-recovery-dialog-actions"><button type="button" className="btn-quiet" disabled={branchCreating} onClick={closeRecovery}>取消</button>{recoveryAction?.needsRecheck ? <button type="button" className="btn-primary" onClick={() => void prepareRecovery(recoveryAction.messageId, recoveryAction.mode)}>重新核对状态</button> : <button type="button" className="btn-primary" disabled={branchCreating} onClick={() => void createRecoveryBranch()}>{branchCreating ? '正在创建…' : '创建重试分支'}</button>}</div>}>
        <div className="agent-recovery-confirm">
          <p>原消息、后续消息和图片全部保留；只在新会话中继续，不会删除或回退原记录。</p>
          <p className="alert alert-warning">原请求可能已经受理，重新发送可能重复调用/计费；已提交的图片继续在原会话完成。</p>
          <p>创建后会恢复原消息和附件草稿，你可以先编辑，再点击发送；本次确认不会调用模型。</p>
          {(text.length > 0 || recoveryAttachments.length > 0 || attachments.items.length > 0) && <p className="alert alert-warning">当前输入框有未发送的文字或附件，将保留在原会话草稿中；返回原会话可继续编辑，不会静默覆盖。</p>}
          {recoveryAction?.error && <p role="alert" className="alert alert-danger">{recoveryAction.error}</p>}
        </div>
      </Dialog>

      <ImageLightbox src={previewUrl} alt="大图预览" label="查看大图" downloadName="ai-assistant-image.png" onClose={() => setPreviewUrl(null)} />
    </div>
  );
}
