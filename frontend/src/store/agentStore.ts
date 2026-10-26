import type { ChatAttachment } from '../services/chatAttachments';
import { agentImageModelChoice, agentImageModelValue, agentLanguageSelection } from '../services/agentModels';
import { reduceAgentMessages, mergeAgentMessages, isAgentTerminal, reconcileAgentMessageState, type AgentMessageEvent } from './agentEventReducer';
import { connectAgentSession, detachAgentMessageTransports, startAgentMessageTransport, finishAgentMessageTransport } from './agentTurnController';
import { create } from 'zustand';
import {
  cancelAgentMessage,
  createAgentSession,
  deleteAgentSession,
  getAgentModels,
  getAgentSession,
  getAgentSessions,
  streamAgentMessage,
  updateAgentSession,
  type AgentChatImageView,
  type AgentChatMessage,
  type AgentChatSession,
  type AgentLanguageModelOption,
  type AgentMessageStatus,
  type AgentImageModelOption,
} from '../api/agent';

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

interface AgentState extends AgentStreamState {
  models: AgentLanguageModelOption[];
  defaultModel: string;
  modelsLoaded: boolean;
  modelsError: string;

  sessions: AgentChatSession[];
  sessionsLoaded: boolean;

  activeSessionId: string | null;
  session: AgentChatSession | null;
  messages: AgentChatMessage[];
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

function previewOf(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, SESSION_PREVIEW_LIMIT);
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export const useAgentStore = create<AgentState>()((set, get) => ({
  streamingMessageId: null,

  models: [],
  defaultModel: '',
  modelsLoaded: false,
  modelsError: '',

  sessions: [],
  sessionsLoaded: false,

  activeSessionId: null,
  session: null,
  messages: [],
  imageModels: [],
  defaultImageModel: null,
  selectedImageModel: '',
  imageModelsError: '',
  detailLoading: false,

  selectedModel: '',
  error: '',

  loadModels: async () => {
    set({ modelsLoaded: false, modelsError: '', imageModelsError: '' });
    try {
      const catalog = await getAgentModels();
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
      set({ modelsLoaded: true, models: [], imageModels: [], modelsError: errorText(error, '模型列表读取失败'), imageModelsError: '生图模型列表读取失败' });
    }
  },

  loadSessions: async () => {
    try {
      set({ sessions: await getAgentSessions(), sessionsLoaded: true });
    } catch (error) {
      set({ sessionsLoaded: true, error: errorText(error, '会话列表读取失败') });
    }
  },

  openSession: async sessionId => {
    if (!sessionId) {
      set({ activeSessionId: null, session: null, messages: [], detailLoading: false, streamingMessageId: null, error: '' });
      return;
    }
    if (get().activeSessionId === sessionId && get().session) { await refreshDetail(sessionId); return; }
    set({ activeSessionId: sessionId, detailLoading: true, session: null, messages: [], error: '' });
    try {
      const detail = await getAgentSession(sessionId);
      // 期间用户可能已经切到别的会话，晚到的响应要丢掉。
      if (get().activeSessionId !== sessionId) return;
      set({
        session: detail.session,
        ...reconcileAgentMessageState(get().messages,detail.messages,get().streamingMessageId==='pending'),
        imageModels: detail.imageModels,
        selectedModel: agentLanguageSelection(get().models, detail.session, get().selectedModel || get().defaultModel),
        detailLoading: false,
      });
    } catch (error) {
      if (get().activeSessionId !== sessionId) return;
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
    try {
      const created = await createAgentSession({
        ...(get().selectedModel ? { model: get().selectedModel } : {}),
        ...(title ? { title } : {}),
      });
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
      set({ error: errorText(error, '新建会话失败') });
      return null;
    }
  },

  renameSession: async title => {
    const current = get().session;
    if (!current) return;
    const next = title.trim();
    if (next === current.title) return;
    try {
      const updated = await updateAgentSession(current.id, { title: next });
      set(state => ({
        session: state.session?.id === updated.id ? updated : state.session,
        sessions: state.sessions.map(item => (item.id === updated.id ? updated : item)),
      }));
    } catch (error) {
      set({ error: errorText(error, '重命名失败') });
    }
  },

  removeSession: async id => {
    try {
      await deleteAgentSession(id);
      set(state => ({
        sessions: state.sessions.filter(item => item.id !== id),
        ...(state.activeSessionId === id
          ? { activeSessionId: null, session: null, messages: [] }
          : {}),
      }));
    } catch (error) {
      set({ error: errorText(error, '删除会话失败') });
    }
  },

  selectModel: async value => {
    const previous = get().selectedModel;
    if (value === previous) return;
    if (get().streamingMessageId || !get().models.some(option => option.value === value)) return;
    set({ selectedModel: value });
    const current = get().session;
    if (!current) return;
    try {
      const updated = await updateAgentSession(current.id, { model: value });
      if (get().activeSessionId !== current.id || get().selectedModel !== value) return;
      set(state => ({
        session: updated,
        sessions: state.sessions.map(item => item.id === updated.id ? updated : item),
      }));
    } catch (error) {
      if (get().activeSessionId === current.id && get().selectedModel === value) set({ selectedModel: previous, error: errorText(error, '切换语言模型失败') });
    }
  },

  selectImageModel: value => {
    if (get().streamingMessageId) return;
    if (value && !get().imageModels.some(model => agentImageModelValue(model) === value)) return;
    set({ selectedImageModel: value });
  },

  send: async (content, onSession, attachments = [], onAccepted) => {
    const text = content.trim() || (attachments.length ? '请查看我上传的附件' : '');
    if (!text) return;
    const state = get();
    if (state.streamingMessageId) return;
    const languageModel = state.selectedModel;
    const imageModel = agentImageModelChoice(state.selectedImageModel);
    set({streamingMessageId:'pending'});

    // 还没有会话时先建一个：用户只想直接开聊，不该先点「新建」。
    let sessionId = state.activeSessionId;
    if (!sessionId) {
      const created = await get().createSession();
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
    let offset = 0;
    const apply = (event: AgentMessageEvent) => set(current => current.activeSessionId !== sessionId ? {} : { messages: reduceAgentMessages(current.messages,event) });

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
            messageId = payload.messageId;
            onAccepted?.();
            apply({ type:'start',...payload,optimisticUserId });
            if(get().activeSessionId===sessionId)set({streamingMessageId:payload.messageId});
          },
          onDelta: payload => { apply({type:'delta',messageId,text:payload.text,offset});offset+=payload.text.length; },
          onImage: payload => apply({type:'image',messageId,image:{id:payload.imageId,position:payload.position,prompt:payload.prompt,status:payload.status,generationId:payload.generationId,imageUrl:null,thumbnailUrl:null,error:''}}),
          onImageUpdate: payload => { const image=get().messages.flatMap(m=>m.images).find(i=>i.id===payload.imageId);if(image)apply({type:'image',messageId,image:{...image,...payload}}); },
          onDone: payload => {apply({type:'done',...payload});if(get().activeSessionId===sessionId)set({streamingMessageId:isAgentTerminal(payload.status)?null:payload.messageId});},
          onError: payload => {apply({type:'error',...payload});if(get().activeSessionId===sessionId)set({error:payload.message});},
        },
        controller.signal,
      );
    } catch (error) {
      if(get().activeSessionId===sessionId)set({error:controller.signal.aborted?'':errorText(error,'连接中断，正在恢复会话')});
    } finally {
      finishAgentMessageTransport(sessionId,controller);
      await refreshDetail(sessionId);
      if(get().streamingMessageId==='pending')set({streamingMessageId:null});
    }
  },
  stop: async () => {
    const {streamingMessageId:messageId,activeSessionId:sessionId}=get();
    if(!messageId||messageId==='pending'||!sessionId)return;
    try {
      const message=await cancelAgentMessage(sessionId,messageId);
      if(get().activeSessionId===sessionId)set(current=>({messages:mergeAgentMessages(current.messages,[message]),streamingMessageId:isAgentTerminal(message.status)?null:message.id}));
    } catch(error) { set({error:errorText(error,'取消未确认，正在核对服务端状态')});await refreshDetail(sessionId); }
  },
  observeSession: id => !id ? () => undefined : connectAgentSession(id,event=>{
    if(get().activeSessionId!==id||event.sessionId!==id||!event.payload.detail)return;
    const detail=event.payload.detail;
    set(current=>({session:detail.session,...reconcileAgentMessageState(current.messages,detail.messages,current.streamingMessageId==='pending'),imageModels:detail.imageModels}));
  },()=>refreshDetail(id)),
  detach: () => detachAgentMessageTransports(),

  clearError: () => set({ error: '' }),
}));


async function refreshDetail(sessionId: string): Promise<void> {
  const store = useAgentStore.getState();
  if (store.activeSessionId !== sessionId) return;
  try {
    const detail = await getAgentSession(sessionId);
    if (useAgentStore.getState().activeSessionId !== sessionId) return;
    useAgentStore.setState({
      session: detail.session,
      ...reconcileAgentMessageState(useAgentStore.getState().messages,detail.messages,useAgentStore.getState().streamingMessageId==='pending'),
      imageModels: detail.imageModels,
      sessions: useAgentStore.getState().sessions.map(item => (
        item.id === detail.session.id ? detail.session : item
      )),
    });
  } catch {
    // 下一次操作会重试；这里静默，避免覆盖正在展示的内容。
  }
}
