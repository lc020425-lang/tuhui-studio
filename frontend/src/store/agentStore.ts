import type { ChatAttachment } from '../services/chatAttachments';
import { agentImageModelChoice, agentImageModelValue, agentLanguageSelection } from '../services/agentModels';
import { reduceAgentMessages, mergeAgentMessages, isAgentTerminal, reconcileAgentMessageState, type AgentMessageEvent } from './agentEventReducer';
import { connectAgentSession, detachAgentMessageTransports, startAgentMessageTransport, finishAgentMessageTransport } from './agentTurnController';
import { create } from 'zustand';
import { useUserStore } from './index';
import { cancelAgentMessage, createAgentSession, createAgentBranch, type AgentBranchMode, type AgentChatSessionDetail, deleteAgentSession, getAgentModels, getAgentSession, getAgentSessions, streamAgentMessage, updateAgentSession, type AgentChatMessage, type AgentChatSession, type AgentLanguageModelOption, type AgentImageModelOption } from '../api/agent';

/**
 * Agent 页面独立 store。刻意与 `useGenerateStore` 隔离：
 * 生图任务的 draft / 结果流是另一套状态机，混在一起会互相覆盖。
 *
 * 数据流：页面 → store action → API → store 状态（单向）。
 * 流式过程中只做「按 id upsert」，永远不追加重复消息。
 */

export interface AgentStreamState {
  /** 正在流式的 assistant 消息 id；null 表示空闲。 */
  streamingMessageId: string | null;
}

export interface AgentComposerDraft {
  content: string;
  attachments: ChatAttachment[];
  retry?: boolean;
}
export interface AgentRecoveryAction {
  sessionId: string;
  messageId: string;
  mode: AgentBranchMode;
  requestId: string;
  expectedRevision?: number;
  phase: 'checking' | 'confirm' | 'creating';
  error: string;
  needsRecheck?: boolean;
}

interface AgentState extends AgentStreamState {
  drafts: Record<string, AgentComposerDraft>;
  recoveryAction: AgentRecoveryAction | null;
  branchRequests: Record<string, string>;
  setDraft: (sessionId: string | null, draft: AgentComposerDraft) => void;
  prepareRecovery: (messageId: string, mode: AgentBranchMode) => Promise<void>;
  confirmRecovery: () => Promise<string | null>;
  applyMessageAction: (messageId: string, mode: 'edit' | 'continue', draft?: AgentComposerDraft, onSession?: (id: string) => void) => Promise<string | null>;
  closeRecovery: () => void;
  models: AgentLanguageModelOption[];
  defaultModel: string;
  modelsLoaded: boolean;
  modelsError: string;

  sessions: AgentChatSession[];
  sessionsLoaded: boolean;

  activeSessionId: string | null;
  session: AgentChatSession | null;
  messages: AgentChatMessage[];
  /** If non-null, the visible tail is a bounded page, not the whole history. */
  historyCursor: number | null;
  historyLoading: boolean;
  imageModels: AgentImageModelOption[];
  defaultImageModel: AgentImageModelOption | null;
  selectedImageModel: string;
  imageModelsError: string;
  detailLoading: boolean;

  /** 当前选中的语言模型（provider::model）。 */
  selectedModel: string;
  /** 页面上要展示的一次性错误（渲染成错误条）。 */
  error: string;

  loadModels: () => Promise<void>;
  loadSessions: () => Promise<void>;
  openSession: (id: string | null) => Promise<void>;
  loadEarlierMessages: () => Promise<void>;
  createSession: (title?: string) => Promise<AgentChatSession | null>;
  renameSession: (title: string) => Promise<void>;
  removeSession: (id: string) => Promise<void>;
  selectModel: (value: string) => Promise<void>;
  selectImageModel: (value: string) => void;
  send: (content: string, onSession?: (id: string) => void, attachments?: ChatAttachment[], onAccepted?: () => void) => Promise<void>;
  stop: () => Promise<void>;
  clearError: () => void;
  observeSession: (id: string | null) => () => void;
  detach: () => void;
}

const SESSION_PREVIEW_LIMIT = 60;
const MESSAGE_PAGE_SIZE = 40;
let viewEpoch = 0;

function previewOf(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, SESSION_PREVIEW_LIMIT);
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

let accountEpoch = 0;
const sessionObservers = new Set<() => void>();
const currentAccount = () => {
  const epoch = accountEpoch;
  return () => accountEpoch === epoch;
};

function draftsWithBranch(drafts: Record<string, AgentComposerDraft>, detail: AgentChatSessionDetail) {
  if (drafts[detail.session.id] || !detail.session.branch?.draft) return drafts;
  const draft = detail.session.branch.draft;
  return { ...drafts, [detail.session.id]: { content: draft.content, attachments: draft.attachments, retry: detail.session.branch.mode === 'retry' } };
}

function recoveryProblem(detail: AgentChatSessionDetail, messageId: string, mode: AgentBranchMode): string {
  if (detail.messages.some(message => message.status === 'pending' || message.status === 'streaming')) return '原会话仍在运行，请等待完成或核对停止结果后再创建分支。';
  const message = detail.messages.find(item => item.id === messageId);
  if (!message) return '原消息已不可用，请重新选择历史节点。';
  if (mode === 'retry' && (message.role !== 'assistant' || !['failed', 'cancelled'].includes(message.status))) return '这条回复已不再是失败或停止状态，已更新原会话，请查看最新结果。';
  if (mode === 'edit' && message.role !== 'user') return '只能编辑用户发送的消息。';
  if (mode === 'continue' && message.role !== 'assistant') return '请从助手回复创建分支。';
  return '';
}

function emptyAgentState() {
  return {
    drafts: {} as Record<string, AgentComposerDraft>,
    recoveryAction: null as AgentRecoveryAction | null,
    branchRequests: {} as Record<string, string>,
    streamingMessageId: null,

    models: [] as AgentLanguageModelOption[],
    defaultModel: '',
    modelsLoaded: false,
    modelsError: '',

    sessions: [] as AgentChatSession[],
    sessionsLoaded: false,

    activeSessionId: null as string | null,
    session: null as AgentChatSession | null,
    messages: [] as AgentChatMessage[],
    historyCursor: null as number | null,
    historyLoading: false,
    imageModels: [] as AgentImageModelOption[],
    defaultImageModel: null as AgentImageModelOption | null,
    selectedImageModel: '',
    imageModelsError: '',
    detailLoading: false,

    selectedModel: '',
    error: '',
  };
}

export const useAgentStore = create<AgentState>()((set, get) => ({
  ...emptyAgentState(),

  setDraft: (sessionId, draft) => set(state => ({ drafts: { ...state.drafts, [sessionId || 'new']: draft } })),

  prepareRecovery: async (messageId, mode) => {
    const state = get();
    const sessionId = state.activeSessionId;
    if (!sessionId || state.streamingMessageId || state.recoveryAction?.phase === 'checking' || state.recoveryAction?.phase === 'creating') return;
    const current = currentAccount();
    const action: AgentRecoveryAction = { sessionId, messageId, mode, requestId: '', phase: 'checking', error: '' };
    set({ recoveryAction: action, error: '' });
    const valid = () => current() && get().activeSessionId === sessionId && get().recoveryAction === action;
    try {
      const detail = await getAgentSession(sessionId);
      if (!valid()) return;
      const reconciled = reconcileAgentMessageState(get().messages, detail.messages, false, true);
      set({ session: detail.session, ...reconciled, imageModels: detail.imageModels, drafts: draftsWithBranch(get().drafts, detail) });
      const problem = recoveryProblem(detail, messageId, mode) || recoveryProblem({ ...detail, messages: reconciled.messages }, messageId, mode) || (reconciled.streamingMessageId ? '原会话仍在运行，请先核对最新状态。' : '');
      if (problem) { set({ recoveryAction: null, error: problem }); return; }
      const expectedRevision = detail.messages.find(message => message.id === messageId)?.revision;
      const signature = JSON.stringify([sessionId, messageId, mode, expectedRevision ?? null]);
      const requestId = get().branchRequests[signature] || crypto.randomUUID();
      set(state => ({ branchRequests: { ...state.branchRequests, [signature]: requestId }, recoveryAction: { ...action, expectedRevision, requestId, phase: 'confirm' } }));
    } catch (error) {
      if (valid()) set({ recoveryAction: null, error: errorText(error, '无法核对原会话，请稍后重试；未创建分支。') });
    }
  },

  confirmRecovery: async () => {
    const action = get().recoveryAction;
    if (!action || action.phase !== 'confirm' || action.needsRecheck || get().activeSessionId !== action.sessionId) return null;
    if (get().streamingMessageId) { set({ recoveryAction: { ...action, error: '原会话仍在运行，请重新核对状态。', needsRecheck: true } }); return null; }
    const target = get().messages.find(message => message.id === action.messageId);
    if (!target || (action.mode === 'retry' && !['failed', 'cancelled'].includes(target.status)) || target.revision !== action.expectedRevision) {
      set({ recoveryAction: { ...action, error: '原消息状态或版本已变化，请重新核对最新结果。', needsRecheck: true } });
      return null;
    }
    const current = currentAccount();
    const creating = { ...action, phase: 'creating' as const, error: '' };
    set({ recoveryAction: creating });
    const valid = () => current() && get().activeSessionId === action.sessionId && get().recoveryAction === creating;
    try {
      const detail = await createAgentBranch(action.sessionId, {
        sourceMessageId: action.messageId, mode: action.mode, requestId: action.requestId,
        ...(action.expectedRevision !== undefined ? { expectedRevision: action.expectedRevision } : {}),
      });
      if (!valid()) return null;
      set(state => ({
        activeSessionId: detail.session.id, session: detail.session, messages: detail.messages,
        historyCursor: detail.pagination?.nextBefore ?? null, historyLoading: false,
        imageModels: detail.imageModels, streamingMessageId: null, detailLoading: false,
        selectedModel: agentLanguageSelection(state.models, detail.session, state.selectedModel || state.defaultModel),
        sessions: [detail.session, ...state.sessions.filter(item => item.id !== detail.session.id)],
        drafts: draftsWithBranch(state.drafts, detail), recoveryAction: null, error: '',
        branchRequests: Object.fromEntries(Object.entries(state.branchRequests).filter(([, key]) => key !== action.requestId)),
      }));
      return detail.session.id;
    } catch (error) {
      if (!valid()) return null;
      const conflict = (error as { response?: { status?: number } })?.response?.status === 409;
      set({ recoveryAction: { ...action, phase: 'confirm', needsRecheck: conflict, error: conflict ? '原会话状态或版本已变化，请重新核对后再确认；未自动重建分支。' : errorText(error, '分支创建结果未确认，请重试；将复用本次请求标识。') } });
      return null;
    }
  },

  applyMessageAction: async (messageId, mode, draft, onSession) => {
    const state = get();
    const sessionId = state.activeSessionId;
    if (!sessionId || state.streamingMessageId || state.recoveryAction?.phase === 'checking' || state.recoveryAction?.phase === 'creating') return null;
    if (mode === 'edit' && (!draft || (!draft.content.trim() && !draft.attachments.length) || draft.attachments.length > 4)) return null;
    const current = currentAccount();
    await get().prepareRecovery(messageId, mode);
    if (!current() || get().activeSessionId !== sessionId) return null;
    const action = get().recoveryAction;
    if (!action || action.sessionId !== sessionId || action.messageId !== messageId || action.mode !== mode || action.phase !== 'confirm') return null;
    const id = await get().confirmRecovery();
    if (!current()) return null;
    if (!id) {
      const failure = get().recoveryAction;
      if (get().activeSessionId === sessionId && failure?.requestId === action.requestId) {
        set({ error: failure.error || '暂时无法创建对话，请重试。', recoveryAction: null });
      }
      return null;
    }
    if (get().activeSessionId !== id) return null;
    if (mode === 'edit' && draft) {
      const content = draft.content.trim();
      const attachments = [...draft.attachments];
      get().setDraft(id, { content, attachments, retry: false });
      // This method is called only by the inline editor's explicit Send action.
      // Keep the replacement draft until the service acknowledges the new turn.
      onSession?.(id);
      if (!current() || get().activeSessionId !== id) return id;
      void get().send(content, undefined, attachments, () => {
        if (!current()) return;
        const saved = get().drafts[id];
        if (!saved) return;
        const sentIds = new Set(attachments.map(file => file.id));
        get().setDraft(id, { ...saved, content: saved.content.trim() === content ? '' : saved.content,
          attachments: saved.attachments.filter(file => !sentIds.has(file.id)), retry: false });
      });
    } else {
      onSession?.(id);
    }
    return id;
  },

  closeRecovery: () => { if (get().recoveryAction?.phase !== 'creating') set({ recoveryAction: null }); },

  loadModels: async () => {
    const current = currentAccount();
    set({ modelsLoaded: false, modelsError: '', imageModelsError: '' });
    try {
      const catalog = await getAgentModels();
      if (!current()) return;
      set({
        models: catalog.items,
        defaultModel: catalog.defaultModel,
        modelsLoaded: true,
        modelsError: catalog.items.length === 0 ? '管理员还没有配置可用的语言模型' : '',
        selectedModel: agentLanguageSelection(catalog.items, get().session, get().selectedModel || catalog.defaultModel),
        imageModels: catalog.imageModels || [],
        defaultImageModel: catalog.defaultImageModel || null,
        imageModelsError: catalog.imageModelsError || '',
      });
    } catch (error) {
      if (!current()) return;
      set({ modelsLoaded: true, models: [], imageModels: [], modelsError: errorText(error, '模型列表读取失败'), imageModelsError: '生图模型列表读取失败' });
    }
  },

  loadSessions: async () => {
    const current = currentAccount();
    try {
      const sessions = await getAgentSessions();
      if (current()) set({ sessions, sessionsLoaded: true });
    } catch (error) {
      if (!current()) return;
      set({ sessionsLoaded: true, error: errorText(error, '会话列表读取失败') });
    }
  },

  openSession: async sessionId => {
    const account = currentAccount();
    if (sessionId !== get().activeSessionId) viewEpoch += 1;
    const epoch = viewEpoch;
    const current = () => account() && epoch === viewEpoch;
    if (!sessionId) {
      set({ activeSessionId: null, session: null, messages: [], detailLoading: false, streamingMessageId: null, recoveryAction: null, error: '', historyCursor: null, historyLoading: false });
      return;
    }
    if (get().activeSessionId === sessionId && get().session) { await refreshDetail(sessionId); return; }
    set({ activeSessionId: sessionId, detailLoading: true, session: null, messages: [], streamingMessageId: null, recoveryAction: null, error: '', historyCursor: null, historyLoading: false });
    try {
      const detail = await getAgentSession(sessionId,{limit:MESSAGE_PAGE_SIZE});
      // 期间用户可能已经切到别的会话，晚到的响应要丢掉。
      if (!current() || get().activeSessionId !== sessionId) return;
      set({
        session: detail.session,
        drafts: draftsWithBranch(get().drafts, detail),
        ...reconcileAgentMessageState(get().messages,detail.messages,get().streamingMessageId==='pending',true),
        historyCursor: detail.pagination?.nextBefore ?? null,
        historyLoading: false,
        imageModels: detail.imageModels,
        selectedModel: agentLanguageSelection(get().models, detail.session, get().selectedModel || get().defaultModel),
        detailLoading: false,
      });
    } catch (error) {
      if (!current() || get().activeSessionId !== sessionId) return;
      set({
        detailLoading: false,
        activeSessionId: null,
        session: null,
        messages: [],
        error: errorText(error, '会话读取失败'),
      });
    }
  },

  createSession: async title => {
    const current = currentAccount();
    try {
      const created = await createAgentSession({
        ...(get().selectedModel ? { model: get().selectedModel } : {}),
        ...(title ? { title } : {}),
      });
      if (!current()) return null;
      set(state => ({
        sessions: [created, ...state.sessions.filter(item => item.id !== created.id)],
        activeSessionId: created.id,
        session: created,
        messages: [],
        detailLoading: false,
        error: '',
      }));
      return created;
    } catch (error) {
      if (!current()) return null;
      set({ error: errorText(error, '新建会话失败') });
      return null;
    }
  },

  renameSession: async title => {
    const activeAccount = currentAccount();
    const current = get().session;
    if (!current) return;
    const next = title.trim();
    if (next === current.title) return;
    try {
      const updated = await updateAgentSession(current.id, { title: next });
      if (!activeAccount()) return;
      set(state => ({
        session: state.session?.id === updated.id ? updated : state.session,
        sessions: state.sessions.map(item => (item.id === updated.id ? updated : item)),
      }));
    } catch (error) {
      if (!activeAccount()) return;
      set({ error: errorText(error, '重命名失败') });
    }
  },

  removeSession: async id => {
    const current = currentAccount();
    try {
      await deleteAgentSession(id);
      if (!current()) return;
      set(state => ({
        sessions: state.sessions.filter(item => item.id !== id),
        ...(state.activeSessionId === id
          ? { activeSessionId: null, session: null, messages: [] }
          : {}),
      }));
    } catch (error) {
      if (!current()) return;
      set({ error: errorText(error, '删除会话失败') });
    }
  },

  selectModel: async value => {
    const activeAccount = currentAccount();
    const previous = get().selectedModel;
    if (value === previous) return;
    if (get().streamingMessageId || !get().models.some(option => option.value === value)) return;
    set({ selectedModel: value });
    const current = get().session;
    if (!current) return;
    try {
      const updated = await updateAgentSession(current.id, { model: value });
      if (!activeAccount() || get().activeSessionId !== current.id || get().selectedModel !== value) return;
      set(state => ({
        session: updated,
        sessions: state.sessions.map(item => item.id === updated.id ? updated : item),
      }));
    } catch (error) {
      if (activeAccount() && get().activeSessionId === current.id && get().selectedModel === value) set({ selectedModel: previous, error: errorText(error, '切换语言模型失败') });
    }
  },

  selectImageModel: value => {
    if (get().streamingMessageId) return;
    if (value && !get().imageModels.some(model => agentImageModelValue(model) === value)) return;
    set({ selectedImageModel: value });
  },

  send: async (content, onSession, attachments = [], onAccepted) => {
    const currentAccountActive = currentAccount();
    const text = content.trim() || (attachments.length ? '请查看我上传的附件' : '');
    if (!text) return;
    const state = get();
    if (state.streamingMessageId || state.recoveryAction) return;
    const languageModel = state.selectedModel;
    const imageModel = agentImageModelChoice(state.selectedImageModel);
    set({streamingMessageId:'pending'});

    // 还没有会话时先建一个：用户只想直接开聊，不该先点「新建」。
    let sessionId = state.activeSessionId;
    if (!sessionId) {
      const created = await get().createSession();
      if (!currentAccountActive()) return;
      if (!created) { set({streamingMessageId:null}); return; }
      sessionId = created.id;
    }

    onSession?.(sessionId);
    const optimisticUserId = `local-user-${Date.now()}`;
    const optimisticUser: AgentChatMessage = {
      id: optimisticUserId,
      attachments,
      role: 'user',
      content: text,
      status: 'completed',
      error: '',
      images: [],
      imageCount: 0,
      provider: '',
      model: '',
      createdAt: new Date().toISOString(),
      completedAt: new Date().toISOString(),
    };
    set(current => ({
      messages: [...current.messages, optimisticUser],
      error: '',
    }));

    const controller = startAgentMessageTransport(sessionId);
    const requestId = crypto.randomUUID();
    let messageId = '';
    let accepted = false;
    let offset = 0;
    const currentSession = () => currentAccountActive() && get().activeSessionId === sessionId;
    const apply = (event: AgentMessageEvent) => {
      if (!currentSession()) return;
      set(current => ({ messages: reduceAgentMessages(current.messages, event) }));
      if (get().messages.some(message => message.needsDetail)) void refreshDetail(sessionId);
    };

    try {
      await streamAgentMessage(
        sessionId,
        {
          content: text,
          ...(attachments.length ? { attachmentIds: attachments.map(item => item.id) } : {}),
          requestId,
          ...(languageModel ? { model: languageModel } : {}),
          ...(imageModel ? { imageProvider: imageModel.provider, imageModel: imageModel.model } : {}),
        },
        {
          onStart: payload => {
            if (!currentAccountActive()) return;
            messageId = payload.messageId;
            if (!accepted) { accepted = true; onAccepted?.(); }
            apply({ type:'start',...payload,optimisticUserId });
            if(currentSession())set({streamingMessageId:payload.messageId});
          },
          onDelta: payload => {
            apply({ type: 'delta', ...payload, messageId, offset: payload.offset ?? offset });
            if (payload.textOffset === undefined) offset += payload.text.length;
          },
          onStatus: payload => { if (messageId || payload.messageId) apply({ ...payload, type: 'status', messageId: payload.messageId || messageId }); },
          onImage: payload => apply({...payload,type:'image',messageId,image:{id:payload.imageId,position:payload.position,prompt:payload.prompt,status:payload.status,generationId:payload.generationId,imageUrl:null,thumbnailUrl:null,error:''}}),
          onImageUpdate: payload => { const image=get().messages.flatMap(m=>m.images).find(i=>i.id===payload.imageId);if(image)apply({...payload,type:'image',messageId,image:{...image,...payload}}); },
          onDone: payload => {apply({type:'done',...payload});if(currentSession())set({streamingMessageId:isAgentTerminal(payload.status)?null:payload.messageId});},
          onError: payload => {apply({type:'error',...payload});if(currentSession())set({error:payload.message});},
        },
        controller.signal,
      );
    } catch (error) {
      if(currentSession())set({error:controller.signal.aborted?'':errorText(error,'连接中断，正在恢复会话')});
    } finally {
      finishAgentMessageTransport(sessionId,controller);
      if (currentAccountActive()) {
        await refreshDetail(sessionId);
        if(currentSession() && get().streamingMessageId==='pending')set({streamingMessageId:null});
      }
    }
  },
  stop: async () => {
    const currentAccountActive = currentAccount();
    const {streamingMessageId:messageId,activeSessionId:sessionId}=get();
    if(!messageId||messageId==='pending'||!sessionId)return;
    try {
      const message=await cancelAgentMessage(sessionId,messageId);
      if(currentAccountActive() && get().activeSessionId===sessionId)set(current=>({messages:mergeAgentMessages(current.messages,[message],true),streamingMessageId:isAgentTerminal(message.status)?null:message.id}));
    } catch(error) { if(currentAccountActive() && get().activeSessionId===sessionId) {set({error:errorText(error,'取消未确认，正在核对服务端状态')});await refreshDetail(sessionId);} }
  },
  loadEarlierMessages: async () => {
    const account=currentAccount();const epoch=viewEpoch;
    const current=()=>account()&&viewEpoch===epoch;
    const {activeSessionId:sessionId,historyCursor,historyLoading}=get();
    if(!sessionId||historyCursor===null||historyLoading)return;
    set({historyLoading:true});
    try {
      const detail=await getAgentSession(sessionId,{limit:MESSAGE_PAGE_SIZE,before:historyCursor});
      if(!current()||get().activeSessionId!==sessionId)return;
      set(state=>({
        ...reconcileAgentMessageState(state.messages,detail.messages,state.streamingMessageId==='pending',true),
        historyCursor:detail.pagination?.hasOlder?detail.pagination.nextBefore:null,
      }));
    } catch(error){if(current()&&get().activeSessionId===sessionId)set({error:errorText(error,'更早消息加载失败，请重试')});}
    finally {if(current()&&get().activeSessionId===sessionId)set({historyLoading:false});}
  },
  observeSession: id => {
    if (!id) return () => undefined;
    const current = currentAccount();
    const disconnect = connectAgentSession(id,event=>{
      if(!current()||get().activeSessionId!==id||event.sessionId!==id||!event.payload.detail)return;
      const detail=event.payload.detail;
      set(state=>({session:detail.session,drafts:draftsWithBranch(state.drafts,detail),...reconcileAgentMessageState(state.messages,detail.messages,state.streamingMessageId==='pending'),imageModels:detail.imageModels,
        // SSE snapshots must not erase the indication that older local/remote history exists.
        historyCursor:state.historyCursor}));
      if (detail.refreshVisibleHistory || get().messages.some(message => message.needsDetail)) void refreshDetail(id,true);
    },deep=>current() ? refreshDetail(id,deep) : Promise.resolve());
    let closed = false;
    const stop = () => {
      if (closed) return;
      closed = true;
      sessionObservers.delete(stop);
      disconnect();
    };
    sessionObservers.add(stop);
    return stop;
  },
  detach: () => detachAgentMessageTransports(),

  clearError: () => set({ error: '' }),
}));

// Identity changes invalidate every pending lane synchronously, before React rerenders.
// Disconnecting transport never cancels a backend turn or deletes its generated work.
useUserStore.subscribe((state, previous) => {
  if (state.token === previous.token && state.userId === previous.userId) return;
  accountEpoch += 1;
  detachAgentMessageTransports();
  for (const stop of [...sessionObservers]) stop();
  useAgentStore.setState(emptyAgentState());
});

const detailReads = new Map<string, Promise<void>>();
async function refreshDetail(sessionId: string, deep = false): Promise<void> {
  const key = accountEpoch + ':' + viewEpoch + ':' + sessionId + ':' + deep;
  const existing = detailReads.get(key);
  if (existing) return existing;
  const read = readDetail(sessionId,deep).finally(() => detailReads.delete(key));
  detailReads.set(key, read);
  return read;
}
async function readDetail(sessionId: string, deep: boolean): Promise<void> {
  const account = currentAccount();
  const epoch = viewEpoch;
  const current = () => account() && epoch === viewEpoch;
  const store = useAgentStore.getState();
  if (store.activeSessionId !== sessionId) return;
  try {
    let detail = await getAgentSession(sessionId,{limit:MESSAGE_PAGE_SIZE});
    if (!current() || useAgentStore.getState().activeSessionId !== sessionId) return;
    // No time-based watermark: commit times, reconnects, >40 new messages and
    // out-of-window image updates are reconciled over the visible range. Each
    // read is bounded and revision-merged; explicit older history stays lazy.
    let floor: number | undefined;
    for (const m of store.messages) if (m.position !== undefined) floor = floor === undefined ? m.position
      : deep ? Math.min(floor, m.position) : Math.max(floor, m.position);
    let page = detail;
    const seen = new Set<number>();
    const incoming = [...detail.messages];
    while (floor !== undefined && page.pagination?.hasOlder && page.pagination.nextBefore !== null
      && page.pagination.nextBefore > floor) {
      const before = page.pagination.nextBefore;
      if (seen.has(before)) throw new Error('会话分页游标未前进');
      seen.add(before);
      page = await getAgentSession(sessionId,{limit:MESSAGE_PAGE_SIZE,before});
      if (!current() || useAgentStore.getState().activeSessionId !== sessionId) return;
      incoming.push(...page.messages.filter(m => m.position === undefined || m.position >= floor));
    }
    detail = { ...detail, messages: incoming };
    useAgentStore.setState({
      session: detail.session,
      drafts: draftsWithBranch(useAgentStore.getState().drafts, detail),
      ...reconcileAgentMessageState(useAgentStore.getState().messages,detail.messages,useAgentStore.getState().streamingMessageId==='pending',true),
      // Tail refresh never moves the history cursor: it would point below already loaded rows.
      imageModels: detail.imageModels,
      sessions: useAgentStore.getState().sessions.map(item => (
        item.id === detail.session.id ? detail.session : item
      )),
    });
  } catch (error) {
    if (!current() || useAgentStore.getState().activeSessionId !== sessionId) return;
    const status = (error as { response?: { status?: number } })?.response?.status;
    if (status === 401 || status === 403 || status === 404) {
      useAgentStore.setState(state => ({
        activeSessionId: null, session: null, messages: [], streamingMessageId: null,
        detailLoading: false, historyLoading: false, historyCursor: null,
        sessions: state.sessions.filter(item => item.id !== sessionId),
        error: errorText(error, '会话不可用，请重新选择'),
      }));
    }
    // 下一次操作会重试；这里静默，避免覆盖正在展示的内容。
  }
}
