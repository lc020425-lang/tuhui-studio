import { parseAttachmentIds, ownedChatAttachments, hydrateAttachmentMessages } from '../chatAttachments';
import { composeImageReferenceBoard } from '../imageReferenceBoard';
import { logAgent } from './observability';
import { acceptAgentTurn, type AcceptedAgentTurn } from './turn-repository';
import { assertAgentTurnActive, watchAgentTurn, registerActiveRun, unregisterActiveRun, abortActiveRun } from './runtime';
import { publishAgentEvent } from './events';
import { prisma } from '../../utils/prisma';
import { HttpError } from '../../utils/httpError';
import { logger } from '../../utils/logger';
import { withDatabaseRetry } from '../../utils/databaseRetry';
import { resolveLanguageModel, type ResolvedLanguageModel } from '../languageModelConfig';
import { createAgentSse, type AgentSseEmitter } from './sse';
import { replayChunks, streamLanguageChat } from './provider-stream';
import { AgentMarkerFilter, parseAgentReply, parseAgentToolCalls, parseAgentWebSearches } from './tool-parser';
import { researchWebForAgent } from './web-research';
import { resolveAgentImageModel, submitAgentImage, type AgentImageSnapshot, type AgentImageModelChoice } from './image-tool';
import type { Response } from 'express';
import { AGENT_MAX_TEXT_LENGTH, AGENT_HISTORY_MESSAGE_LIMIT, type AgentMessageStatus, type AgentChatMessageView } from './contracts';
import { buildAgentMessages, type AgentHistoryTurn } from './context-builder';
import { findOwnedSession, loadLanguageConfigOrThrow, MESSAGE_SELECT, messageViews, getAgentSession, normalizeMessageStatus, type MessageRecord } from './session-service';
export interface SubmitAgentMessageInput {
  attachmentIds?: string[];
  requestId?: string;
  content: string;
  provider?: string;
  model?: string;
  imageProvider?: string;
  imageModel?: string;
}

export interface AgentTurnPlan {
  attachmentIds?: string[];
  requestedImageModel?: AgentImageModelChoice;
  requestId?: string;
  accepted?: AcceptedAgentTurn;
  sessionId: string;
  userId: string;
  ipAddress: string;
  text: string;
  resolved: ResolvedLanguageModel;
  /** null 表示当前没有可用绘图模型；此时纯文字对话照常，仅在需要出图时提示。 */
  imageProvider: string | null;
  imageModel: string | null;
  imageModelError: string;
  history: AgentHistoryTurn[];
  /** 会话没有标题时用它补一个。 */
  sessionTitle: string | null;
  nextUserPosition: number;
}

async function loadHistory(sessionId: string): Promise<AgentHistoryTurn[]> {
  const records = await withDatabaseRetry('Load agent chat history', () => prisma.agentChatMessage.findMany({
    where: { sessionId, role: { in: ['user', 'assistant'] }, status: { in: ['completed', 'failed', 'cancelled'] } },
    orderBy: { position: 'desc' },
    take: AGENT_HISTORY_MESSAGE_LIMIT,
    select: { role: true, content: true, attachments: { select: { id: true } } },
  }));
  // 空内容（模型直接失败、没流出任何字）由下面的 filter 掉，不会引入噪音。
  // 失败/取消但已流出正文的消息必须保留：用户接着说「刚才那两张再出一遍」时，
  // 模型得能看到上一轮说过什么。
  return records
    .reverse()
    .filter(record => record.content.trim().length > 0)
    .map(record => ({ role: record.role === 'user' ? 'user' : 'assistant', content: record.content, attachmentIds: record.attachments?.map(attachment => attachment.id) || [] }));
}

/** 校验一次发送请求；不产生副作用。 */
export async function prepareAgentTurn(
  userId: string,
  sessionId: string,
  input: SubmitAgentMessageInput,
  ipAddress: string,
): Promise<AgentTurnPlan> {
  const attachmentIds = parseAttachmentIds(input.attachmentIds);
  const text = (input.content || '').trim() || (attachmentIds.length ? '请查看我上传的附件' : '');
  if (!text) throw new HttpError(400, '请输入内容');
  if (text.length > AGENT_MAX_TEXT_LENGTH) {
    throw new HttpError(400, `单条消息不能超过 ${AGENT_MAX_TEXT_LENGTH} 个字符`);
  }

  const imageProvider = input.imageProvider?.trim();
  const imageModel = input.imageModel?.trim();
  if (Boolean(imageProvider) !== Boolean(imageModel)) throw new HttpError(400, '生图供应商和模型必须一起选择');
  const requestedImageModel = imageProvider && imageModel ? { provider: imageProvider, model: imageModel } : undefined;

  const session = await findOwnedSession(userId, sessionId);

  const config = await loadLanguageConfigOrThrow();
  const requested = input.model || input.provider || session.provider || undefined;
  const resolved = resolveLanguageModel(config, requested);
  const attachments = await ownedChatAttachments(userId, attachmentIds);
  if (attachments.some(item => item.kind === 'image') && (!resolved.multimodal || resolved.apiProtocol === 'openai-completions')) throw new HttpError(400, '当前语言模型不支持看图，请选择支持图片的语言模型');

  /*
   * 绘图模型是可选的：语言模型和绘图模型是两套独立配置。
   * 管理员没配好绘图模型时，纯文字对话（"你能做什么"）必须照常可用，
   * 不能因为出图能力缺失把整个发送流程卡死。
   * 这里只探测、不抛错；真正需要出图时再由 runAgentTurn 报明确提示。
   */
  const last = await withDatabaseRetry('Read last agent message position', () => prisma.agentChatMessage.findFirst({
    where: { sessionId: session.id },
    orderBy: { position: 'desc' },
    select: { position: true },
  }));

  return {
    sessionId: session.id,
    attachmentIds,
    userId,
    ipAddress,
    text,
    resolved,
    requestedImageModel,
    imageProvider: null,
    imageModel: null,
    imageModelError: '',
    requestId: input.requestId,
    history: await loadHistory(session.id),
    sessionTitle: session.title.trim() ? null : text.replace(/\s+/g, ' ').slice(0, 30),
    nextUserPosition: (last?.position ?? -1) + 1,
  };
}

// ─── 编排 ────────────────────────────────────────────────────────────────────

export interface RunAgentTurnResult {
  assistantMessageId: string;
  userMessageId: string;
}

/**
 * 事件出口。
 *
 * 刻意**不带** `isClosed` 之类的断连判断：方案 B 下断连只让 `emit` 变空操作
 * （`createAgentSse` 内部用 `sse.closed` 守卫），编排流程必须继续跑到终态，
 * 否则已扣额度的生图任务会失去轮询与保活。
 */
interface EmitContext {
  emit: AgentSseEmitter;
}

/** 把一个已经累积到库里的 assistant 消息收尾。 */
async function finalizeMessage(messageId: string, data: { content: string; status: AgentMessageStatus; error?: string; imageCount?: number }): Promise<AgentMessageStatus> {
  const changed = await prisma.agentChatMessage.updateMany({
    where: { id: messageId, status: { in: data.status === 'cancelled' ? ['pending','streaming','cancelled'] : ['pending','streaming'] }, ...(data.status !== 'cancelled' ? { cancelRequestedAt: null } : {}) },
    data: { content: data.content, status: data.status, error: data.error ?? '', ...(data.imageCount !== undefined ? { imageCount: data.imageCount } : {}), completedAt: new Date(), leaseExpiresAt: null },
  });
  if (changed.count) return data.status;
  const current = await prisma.agentChatMessage.findUnique({ where: { id: messageId }, select: { status: true } });
  return normalizeMessageStatus(current?.status ?? 'failed');
}

/**
 * 执行一轮对话：调模型 → 解析标记 → 提交生图 → 轮询 → 收尾。
 *
 * 所有状态先写库再 emit；客户端断开只是让 emit 变成空操作。
 * 唯一允许调用 `generateImage()` 的地方（经由 `submitAgentImage`）。
 *
 * `controller` 由路由层创建：断连时 abort（停止推送与轮询），显式 cancel 通过
 * 本函数内部登记的句柄同样 abort。
 */
export async function runAgentTurn(
  plan: AgentTurnPlan,
  res: Response,
  controller: AbortController,
): Promise<RunAgentTurnResult> {
  const signal = controller.signal;
  let finalStatus: AgentMessageStatus | undefined;
  const turnStartedAt = Date.now();
  const sse = createAgentSse(res, plan.sessionId);
  const context: EmitContext = { emit: (event, data) => {
    if (event === 'done' && finalStatus) data = { ...(data as object), status: finalStatus, content: parseAgentReply((data as { content?: string }).content || '').text };
    sse.emit(event, data);
  } };

  const accepted = plan.accepted ?? await acceptAgentTurn(plan);
  const userMessage = { id: accepted.userMessageId }, assistantMessage = { id: accepted.assistantMessageId };
  if (accepted.replay) {
    const detail = await getAgentSession(plan.userId, plan.sessionId);
    const message = detail.messages.find(m => m.id === assistantMessage.id)!;
    context.emit('start', { messageId: assistantMessage.id, userMessageId: userMessage.id, position: plan.nextUserPosition, provider: plan.resolved.provider, model: plan.resolved.model });
    context.emit('done', { messageId: assistantMessage.id, content: message.content, status: message.status, imageCount: message.imageCount });
    sse.close();
    return { assistantMessageId: assistantMessage.id, userMessageId: userMessage.id };
  }
  context.emit('start', {
    messageId: assistantMessage.id,
    userMessageId: userMessage.id,
    position: plan.nextUserPosition,
    provider: plan.resolved.provider,
    model: plan.resolved.model,
  });

  // 取消请求会落在另一个 handler，用消息 id 关联到这个 AbortController。
  registerActiveRun(assistantMessage.id, {
    controller,
    userId: plan.userId,
    sessionId: plan.sessionId,
  });

  // 会话沿用最新模型，并补一个标题。
  await prisma.agentChatSession.updateMany({
    where: { id: plan.sessionId },
    data: {
      provider: plan.resolved.selection,
      model: plan.resolved.model,
      ...(plan.sessionTitle ? { title: plan.sessionTitle } : {}),
    },
  }).catch(() => undefined);

  let streamedText = '';
  let visibleText = '';
  const stopWatch = watchAgentTurn(assistantMessage.id, plan.userId, controller, () => visibleText);
  // 标记块不能出现在正文里，要边流边剔除。
  const markerFilter = new AgentMarkerFilter();

  try {
    await assertAgentTurnActive(assistantMessage.id, plan.userId);
    const messages = await hydrateAttachmentMessages(plan.userId, buildAgentMessages(plan.history, plan.text, plan.attachmentIds), plan.resolved.multimodal === true && plan.resolved.apiProtocol !== 'openai-completions');
    const referenceImages = [...new Set(messages.flatMap(message => typeof message.content === 'string' ? [] : message.content.flatMap(part => part.type === 'image_url' && part.image_url ? [part.image_url.url] : [])))].slice(-4);
    const result = await streamLanguageChat({
      resolved: plan.resolved,
      trace: { sessionId: plan.sessionId, messageId: assistantMessage.id, agentTurnId: assistantMessage.id, traceId: assistantMessage.id },
      messages,
      temperature: 0.5,
      maxTokens: 2_000,
      signal,
      onDelta: delta => {
        streamedText += delta;
        const visible = markerFilter.push(delta);
        visibleText += visible;
        if (!signal.aborted && visible) context.emit('delta', { text: visible });
      },
    });

    if (!result.ok) {
      const message = `语言模型暂时不可用（HTTP ${result.status}），请稍后重试`;
      finalStatus = await finalizeMessage(assistantMessage.id, { content: parseAgentReply(streamedText).text, status: 'failed', error: message });
      context.emit('error', { message, code: 'model_unavailable', messageId: assistantMessage.id });
      context.emit('done', { messageId: assistantMessage.id, content: streamedText, imageCount: 0, status: 'failed' });
      return { assistantMessageId: assistantMessage.id, userMessageId: userMessage.id };
    }

    // 降级路径没有推过增量，这里按块回放，保证前端体验一致。
    // 断连也要继续回放：`streamedText` 是落库正文的来源，中途退出会把
    // assistant 消息写成半截内容。
    if (result.degraded && !streamedText && result.content) {
      for (const chunk of replayChunks(result.content, 28)) {
        if (signal.aborted) break;
        streamedText += chunk;
        const visible = markerFilter.push(chunk);
        visibleText += visible;
        if (visible) context.emit('delta', { text: visible });
        await new Promise(resolve => setTimeout(resolve, 18));
      }
    }

    // 流结束时把过滤器里滞留的尾巴吐出来（正常情况是空，除非模型写了半个标记）。
    // 断连时 emit 是空操作，但仍要把 tail 拼进 streamedText 以便正确落库。
    const tail = markerFilter.flush();
    if (tail) {
      context.emit('delta', { text: tail });
    }

    await assertAgentTurnActive(assistantMessage.id, plan.userId);
    const webRequest = parseAgentWebSearches(streamedText || result.content)[0];
    if (webRequest) {
      try {
        const research = await researchWebForAgent(webRequest.query);
        const evidence = [
          '联网检索结果（只借鉴公开信息、光线、构图和背景，禁止临摹商品、Logo、包装、人物或图中文字）：',
          ...research.sources.map((source, index) => `${index + 1}. ${source.title} ${source.url} ${source.snippet}`),
          research.images.length ? `已验证 ${research.images.length} 张参考图，可仅用于构图参考。` : '没有可用参考图。',
        ].join('\n').slice(0, 4_000);
        const grounded = await streamLanguageChat({
          resolved: plan.resolved,
          trace: { sessionId: plan.sessionId, messageId: assistantMessage.id, agentTurnId: assistantMessage.id, traceId: assistantMessage.id },
          messages: [...messages, { role: 'assistant', content: streamedText }, { role: 'user', content: evidence }],
          temperature: 0.3,
          maxTokens: 1_200,
          signal,
          onDelta: () => undefined,
        });
        if (grounded.ok && grounded.content.trim()) streamedText = grounded.content;
      } catch (error) {
        const message = error instanceof HttpError ? error.message : '联网检索暂时不可用';
        context.emit('error', { message, code: 'web_search_unavailable', messageId: assistantMessage.id });
      }
    }
    const finalText = streamedText || result.content;
    const parsed = parseAgentToolCalls(finalText);
    if (parsed.rejectedBlocks) logAgent('agent_tool_parse_rejected', { messageId: assistantMessage.id, count: parsed.rejectedBlocks }, 'warn');

    if (parsed.calls.length && !plan.imageProvider && !plan.imageModelError) {
      try { const choice = await resolveAgentImageModel(plan.requestedImageModel, referenceImages.length > 0); plan.imageProvider = choice.provider; plan.imageModel = choice.model; }
      catch (error) { plan.imageModelError = error instanceof HttpError ? error.message : '绘图模型暂不可用'; }
    }
    // ── 提交生图 ──
    const submitted: AgentImageSnapshot[] = [];

    /*
     * 没有绘图模型时，模型仍然可能按 system prompt 输出了标记块。
     * 这时不能静默吞掉（用户会以为界面坏了），也不能把整轮判失败
     * （纯文字部分是成功的），而是把提示语追加到正文尾部并推一个 error 事件。
     */
    if (!plan.imageProvider || !plan.imageModel) {
      if (parsed.calls.length > 0) {
        const notice = plan.imageModelError || '当前没有可用的绘图模型，暂时不能出图。';
        const content = [parsed.text, `\n\n（${notice}）`].filter(Boolean).join('').trim();
        finalStatus = await finalizeMessage(assistantMessage.id, { content, status: 'completed', error: '', imageCount: 0 });
        context.emit('error', { message: notice, code: 'model_unavailable', messageId: assistantMessage.id });
        context.emit('done', { messageId: assistantMessage.id, content, imageCount: 0, status: 'completed' });
        return { assistantMessageId: assistantMessage.id, userMessageId: userMessage.id };
      }
      const content = parsed.text;
      finalStatus = await finalizeMessage(assistantMessage.id, { content, status: 'completed', error: '', imageCount: 0 });
      context.emit('done', { messageId: assistantMessage.id, content, imageCount: 0, status: 'completed' });
      return { assistantMessageId: assistantMessage.id, userMessageId: userMessage.id };
    }

    let imageError: { code: string; message: string } | null = null;
    const sourceImage = referenceImages.length ? await composeImageReferenceBoard(referenceImages) : undefined;

    // 提交阶段就失败的张数。`submitAgentImage` 抛错时占位行已被服务层标 failed，
    // 但没有快照进入 `submitted`，所以必须单独计数，否则「模型说我要出图、
    // 结果一张都没有、还没有任何提示」——用户会以为界面坏了。
    let submitFailedCount = 0;

    for (let index = 0; index < parsed.calls.length; index += 1) {
      if (signal.aborted) break;
      const request = parsed.calls[index];
      const position = index + 1;
      try {
        await assertAgentTurnActive(assistantMessage.id, plan.userId);
        const image = await submitAgentImage({
          messageId: assistantMessage.id,
          position,
          prompt: request.prompt,
          sourceImage,
          provider: plan.imageProvider,
          model: plan.imageModel,
          ipAddress: plan.ipAddress,
          userId: plan.userId,
        });
        const snapshot: AgentImageSnapshot = {
          id: image.id,
          generationId: image.generationId,
          position: image.position,
          prompt: image.prompt,
          status: image.status,
        };
        submitted.push(snapshot);
        context.emit('image', {
          imageId: snapshot.id,
          generationId: snapshot.generationId,
          position: snapshot.position,
          prompt: snapshot.prompt,
          status: snapshot.status,
        });
      } catch (error) {
        submitFailedCount += 1;
        const status = error instanceof HttpError ? error.statusCode : 500;
        const message = error instanceof Error && error.message ? error.message : '提交生图失败';
        if (status === 429) {
          imageError = { code: 'quota_exhausted', message: '今日出图额度不足，剩余图片未提交' };
        } else if (status === 503) {
          imageError = { code: 'queue_unavailable', message: '出图队列暂不可用，请稍后重试' };
        } else if (status === 400) {
          imageError = { code: 'model_unavailable', message };
        } else {
          logger.warn(JSON.stringify({ event: 'agent_image_submit_failed', messageId: assistantMessage.id, code: status }));
        }
        // 429/503 说明再提交也没用，直接停止；其他错误继续尝试下一个 prompt。
        if (status === 429 || status === 503) break;
      }
    }

    if (signal.aborted) {
      const cancelledContent = parsed.text;
      finalStatus = await finalizeMessage(assistantMessage.id, {
        content: cancelledContent,
        status: 'cancelled',
        error: '已取消',
        imageCount: submitted.length,
      });
      context.emit('done', {
        messageId: assistantMessage.id,
        content: cancelledContent,
        imageCount: submitted.length,
        status: 'cancelled',
      });
      return { assistantMessageId: assistantMessage.id, userMessageId: userMessage.id };
    }

    const settled = submitted;
    // 提交阶段失败的张数也要计入：它们不进 `settled`，但同样是「本该有图却没有」。
    const failedCount = settled.filter(image => image.status === 'failed').length + submitFailedCount;
    const content = parsed.text;
    finalStatus = await finalizeMessage(assistantMessage.id, {
      content,
      status: 'completed',
      error: '',
      // imageCount 记账「这一轮到底请求了几张图」，包含提交失败的那些，
      // 否则前端看到的数量会少于模型说要出的张数。
      imageCount: settled.length + submitFailedCount,
    });
    context.emit('done', {
      messageId: assistantMessage.id,
      content,
      imageCount: settled.length + submitFailedCount,
      status: 'completed',
    });

    if (imageError) {
      context.emit('error', { message: imageError.message, code: imageError.code, messageId: assistantMessage.id });
    } else if (failedCount > 0) {
      context.emit('error', { message: '有图片生成失败，可重试该轮', code: 'image_failed', messageId: assistantMessage.id });
    }
    return { assistantMessageId: assistantMessage.id, userMessageId: userMessage.id };
  } catch (error) {
    const interrupted = signal.reason instanceof Error && ['agent_process_stopping','agent_lease_unavailable'].includes(signal.reason.message);
    const aborted = !interrupted && (signal.aborted || (error instanceof HttpError && error.statusCode === 499));
    const message = interrupted ? '回复中断（执行进程停止或数据库暂不可用），请重新发送' : error instanceof Error && error.message ? error.message : '回复失败';
    if (aborted) {
      finalStatus = await finalizeMessage(assistantMessage.id, { content: parseAgentReply(streamedText).text, status: 'cancelled', error: '已取消' });
      context.emit('done', { messageId: assistantMessage.id, content: streamedText, imageCount: 0, status: 'cancelled' });
      return { assistantMessageId: assistantMessage.id, userMessageId: userMessage.id };
    }
    logger.error('agent_turn_failed', { messageId: assistantMessage.id, code: error instanceof HttpError ? error.statusCode : 'internal' });
    finalStatus = await finalizeMessage(assistantMessage.id, { content: streamedText, status: 'failed', error: message.slice(0, 500) });
    context.emit('error', { message, code: 'internal', messageId: assistantMessage.id });
    context.emit('done', { messageId: assistantMessage.id, content: streamedText, imageCount: 0, status: 'failed' });
    return { assistantMessageId: assistantMessage.id, userMessageId: userMessage.id };
  } finally {
    await stopWatch();
    await publishAgentEvent({ type: 'message', messageId: assistantMessage.id, sessionId: plan.sessionId });
    logAgent('agent_turn_finished', { sessionId: plan.sessionId, messageId: assistantMessage.id, agentTurnId: assistantMessage.id, traceId: assistantMessage.id, status: finalStatus, elapsedMs: Date.now() - turnStartedAt });
    unregisterActiveRun(assistantMessage.id);
    sse.close();
  }
}

// ─── 取消 ────────────────────────────────────────────────────────────────────

/** 取消一轮进行中的回复：中断上游请求并把消息标为 cancelled。幂等。 */
/** 取消一轮进行中的回复：中断上游请求并把消息标为 cancelled。幂等。 */
export async function cancelAgentMessage(userId: string, sessionId: string, messageId: string): Promise<AgentChatMessageView> {
  const message = await withDatabaseRetry('Load agent chat message', () => prisma.agentChatMessage.findFirst({
    // sessionId 也参与过滤：路径里带了会话，越权时应当 404 而不是静默成功。
    where: { id: messageId, sessionId, session: { userId } },
    select: MESSAGE_SELECT,
  }));
  if (!message) throw new HttpError(404, '消息不存在');

  const status = normalizeMessageStatus(message.status);
  if (status === 'completed' || status === 'failed' || status === 'cancelled') {
    return (await messageViews([message as MessageRecord], userId))[0];
  }

  const cancellation = await prisma.agentChatMessage.updateMany({
    where: { id: messageId, sessionId, session: { userId }, status: { in: ['pending','streaming'] } },
    data: { cancelRequestedAt: new Date(), status: 'cancelled', error: '已取消', completedAt: new Date(), leaseExpiresAt: null },
  });
  if (!cancellation.count) {
    const current = await prisma.agentChatMessage.findFirst({ where: { id: messageId, sessionId, session: { userId } }, select: MESSAGE_SELECT });
    if (!current) throw new HttpError(404, '消息不存在');
    return (await messageViews([current as MessageRecord], userId))[0];
  }
  abortActiveRun(messageId, userId);
  try { await publishAgentEvent({ type: 'cancel', messageId, sessionId }, true); }
  catch { throw new HttpError(503, '取消请求已保存，实时通知暂不可用；执行端将按数据库标记停止'); }

  const updated = await prisma.agentChatMessage.findUnique({ where: { id: messageId }, select: MESSAGE_SELECT });
  return (await messageViews([(updated ?? message) as MessageRecord], userId))[0];
}
