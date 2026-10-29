'use strict';

const { verifyDatabase, verifyRedis } = require('./verification-environment.cjs');
if (process.env.AGENT_VERIFY_ISOLATED !== 'true') throw new Error('必须显式确认隔离验收环境');
verifyDatabase(process.env.DATABASE_URL);
verifyRedis(process.env.REDIS_URL);

const assert = require('node:assert/strict');
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const { prisma } = require('../../dist/utils/prisma');
const { createAgentBranch } = require('../../dist/services/agent/branch-service');
const { agentRouter } = require('../../dist/routes/agent');
const { errorHandler } = require('../../dist/middleware/errorHandler');
const { stopAgentEvents } = require('../../dist/services/agent/events');

const results = [];
let api;
let providerCalls = 0;

async function check(name, run) {
  await run();
  results.push({ name, passed: true });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') return reject(new Error('HTTP fixture 未取得随机端口'));
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

function call(base, path, { token, body, method = body === undefined ? 'GET' : 'POST' } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${base}${path}`);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const request = http.request(url, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let parsed;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
        resolve({ status: response.statusCode, body: parsed, text });
      });
    });
    request.on('error', reject);
    if (payload) request.write(payload);
    request.end();
  });
}

function tokenFor(user) {
  return jwt.sign({ userId: user.id, tokenVersion: user.tokenVersion, tokenType: 'user' }, process.env.JWT_SECRET);
}

function traceFor() {
  return JSON.stringify({
    version: 1,
    activities: [{ eventId: 'activity-fixture', phase: 'thinking', label: 'fixture', observedAt: new Date().toISOString() }],
    sources: [{ id: 'source-fixture', url: 'https://fixture.invalid/source', title: 'fixture', type: 'text_link', observedAt: new Date().toISOString(), eventId: 'source-event' }],
    publicSummaries: [{ id: 'summary-fixture', eventId: 'summary-event', text: 'fixture summary', type: 'publicSummary', observedAt: new Date().toISOString() }],
    sourceEvents: [{ eventId: 'source-event', sourceId: 'source-fixture', observedAt: new Date().toISOString(), type: 'text_link' }],
    cancel: { textStopped: true, unsubmittedStopped: true, acceptedImagesContinue: false, reason: 'fixture', pendingImages: 0 },
  });
}

async function sessionSnapshot(sessionId) {
  const rows = await prisma.agentChatMessage.findMany({
    where: { sessionId },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: {
      id: true, position: true, role: true, content: true, status: true, error: true,
      imageCount: true, provider: true, model: true, revision: true, textOffset: true,
      trace: true, attachments: { select: { id: true }, orderBy: { createdAt: 'asc' } },
      images: { orderBy: { position: 'asc' }, select: { id: true, position: true, generationId: true, status: true } },
    },
  });
  return rows.map(row => ({
    ...row,
    attachments: row.attachments.map(item => item.id),
    images: row.images.map(image => ({ ...image })),
  }));
}

async function relationAttachmentCount(sessionId) {
  return prisma.chatAttachment.count({ where: { messages: { some: { sessionId } } } });
}

async function main() {
  // 分支流程不得触发上游语言模型或生图供应商；HTTP API 也使用本机 http.request。
  globalThis.fetch = async () => {
    providerCalls += 1;
    throw new Error('agent branch verification forbids provider calls');
  };

  const owner = await prisma.user.create({ data: { username: `agent-branch-owner-${randomUUID()}`, password: 'non-login-fixture' } });
  const other = await prisma.user.create({ data: { username: `agent-branch-other-${randomUUID()}`, password: 'non-login-fixture' } });
  const source = await prisma.agentChatSession.create({ data: { userId: owner.id, title: 'branch source fixture', provider: 'fixture-provider', model: 'fixture-model' } });
  const attachment = await prisma.chatAttachment.create({
    data: { userId: owner.id, name: 'branch-source.txt', mimeType: 'text/plain', kind: 'text', size: 14, storageDir: 'fixture-branch', text: 'source attachment' },
  });
  const createdAt = new Date(Date.now() - 5_000);
  const makeMessage = (data, attachments = []) => prisma.agentChatMessage.create({
    data: {
      sessionId: source.id,
      content: '',
      error: '',
      provider: 'fixture-provider',
      model: 'fixture-model',
      revision: 1,
      textOffset: 0,
      imageCount: 0,
      trace: '[]',
      createdAt,
      ...data,
      ...(attachments.length ? { attachments: { connect: attachments.map(id => ({ id })) } } : {}),
    },
  });
  const sourceUser = await makeMessage({ position: 0, role: 'user', content: '用户前缀😀', status: 'completed', textOffset: '用户前缀😀'.length, completedAt: createdAt }, [attachment.id]);
  const sourceAssistant = await makeMessage({ position: 1, role: 'assistant', content: '助手已完成', status: 'completed', textOffset: '助手已完成'.length, imageCount: 1, trace: traceFor(), completedAt: createdAt });
  const retryUser = await makeMessage({ position: 2, role: 'user', content: '原始重试输入', status: 'completed', textOffset: '原始重试输入'.length, completedAt: createdAt }, [attachment.id]);
  const retryAssistant = await makeMessage({ position: 3, role: 'assistant', content: '上游失败文本', status: 'failed', error: 'fixture failure', textOffset: '上游失败文本'.length, trace: traceFor(), completedAt: createdAt });
  const editUser = await makeMessage({ position: 4, role: 'user', content: '待编辑草稿', status: 'completed', textOffset: '待编辑草稿'.length, completedAt: createdAt }, [attachment.id]);
  await makeMessage({ position: 5, role: 'assistant', content: '编辑后的旧回复', status: 'completed', textOffset: '编辑后的旧回复'.length, completedAt: createdAt });
  const activeAssistant = await makeMessage({ position: 6, role: 'assistant', content: '仍在生成', status: 'streaming', textOffset: '仍在生成'.length });
  const generation = await prisma.generatedImage.create({
    data: { userId: owner.id, prompt: 'branch generation fixture', provider: 'fixture-provider', model: 'fixture-image-model', imageUrl: `/uploads/branch-${randomUUID()}.png`, status: 'completed' },
  });
  await prisma.agentChatImage.create({ data: { messageId: sourceAssistant.id, position: 0, generationId: generation.id, status: 'completed', prompt: 'branch generation fixture' } });

  const sourceBefore = await sessionSnapshot(source.id);
  const sourceMessageCountBefore = await prisma.agentChatMessage.count({ where: { sessionId: source.id } });
  const sourceImageCountBefore = await prisma.agentChatImage.count({ where: { message: { sessionId: source.id } } });
  const sourceAttachmentCountBefore = await relationAttachmentCount(source.id);
  const generationCountBefore = await prisma.generatedImage.count({ where: { userId: owner.id } });
  const ownerToken = tokenFor(owner);
  const otherToken = tokenFor(other);

  const app = express();
  app.use(express.json());
  app.use('/api/agent', agentRouter);
  app.use(errorHandler);
  api = http.createServer(app);
  const base = await listen(api);

  await check('未认证分支请求返回 401', async () => {
    const response = await call(base, `/api/agent/sessions/${source.id}/branches`, {
      body: { sourceMessageId: sourceAssistant.id, mode: 'continue', requestId: randomUUID() },
    });
    assert.equal(response.status, 401);
  });

  const continueRequestId = randomUUID();
  let continueResponse;
  await check('continue 路由返回 201 且不触发供应商', async () => {
    continueResponse = await call(base, `/api/agent/sessions/${source.id}/branches`, {
      token: ownerToken,
      body: { sourceMessageId: sourceAssistant.id, mode: 'continue', requestId: continueRequestId, expectedRevision: sourceAssistant.revision },
    });
    assert.equal(continueResponse.status, 201);
    assert.equal(continueResponse.body.session.branch.mode, 'continue');
    assert.equal(continueResponse.body.session.branch.sourceSessionId, source.id);
    assert.equal(continueResponse.body.session.branch.sourceMessageId, sourceAssistant.id);
    assert.equal(continueResponse.body.session.branch.hasSourceImages, true);
    assert.equal(continueResponse.body.messages.length, 2, 'continue 只复制目标及其前缀');
    const branchMeta = JSON.parse((await prisma.agentChatSession.findUnique({ where: { id: continueResponse.body.session.id }, select: { branchMeta: true } })).branchMeta);
    assert.equal(branchMeta.ownerId, owner.id);
    assert.equal(branchMeta.prefixCount, 2);
    assert.equal(providerCalls, 0);
  });
  const continueBranchId = continueResponse.body.session.id;

  await check('分支复制保留前缀文本和附件关联但图片置空', async () => {
    const messages = continueResponse.body.messages;
    assert.deepEqual(messages.map(message => message.content), [sourceUser.content, sourceAssistant.content]);
    assert.ok(messages.every(message => ![sourceUser.id, sourceAssistant.id].includes(message.id)), '分支消息必须使用新 message id');
    assert.ok(messages.every(message => ['completed', 'failed', 'cancelled'].includes(message.status)), '分支消息必须保持终态');
    assert.ok(messages[0].attachments.some(item => item.id === attachment.id));
    assert.ok(messages.every(message => message.images.length === 0 && message.imageCount === 0));
    const rows = await prisma.agentChatMessage.findMany({ where: { sessionId: continueBranchId }, orderBy: { position: 'asc' }, select: { trace: true, attachments: { select: { id: true } } } });
    assert.equal(JSON.parse(rows[0].trace).activities.length, 0, '分支 trace 去掉 activities');
    assert.equal(JSON.parse(rows[0].trace).cancel, undefined, '分支 trace 去掉 cancel');
    assert.equal(JSON.parse(rows[1].trace).activities.length, 0, '分支 trace 去掉 activities');
    assert.equal(JSON.parse(rows[1].trace).cancel, undefined, '分支 trace 去掉 cancel');
    assert.equal(JSON.parse(rows[1].trace).sources.length, 1);
    assert.deepEqual(rows[0].attachments.map(item => item.id), [attachment.id]);
  });

  await check('同 requestId 并发幂等返回同一分支', async () => {
    const responses = await Promise.all(Array.from({ length: 12 }, () => createAgentBranch(owner.id, source.id, {
      sourceMessageId: sourceAssistant.id, mode: 'continue', requestId: continueRequestId, expectedRevision: sourceAssistant.revision,
    })));
    assert.ok(responses.every(detail => detail.session.id === continueBranchId));
    assert.equal(await prisma.agentChatSession.count({ where: { id: continueBranchId } }), 1);
  });

  await check('同 key 不同参数返回 409', async () => {
    await assert.rejects(createAgentBranch(owner.id, source.id, {
      sourceMessageId: editUser.id, mode: 'edit', requestId: continueRequestId,
    }), error => error && error.statusCode === 409);
  });

  await check('错误 revision 返回 409 且不创建分支', async () => {
    const requestId = randomUUID();
    await assert.rejects(createAgentBranch(owner.id, source.id, {
      sourceMessageId: sourceAssistant.id, mode: 'continue', requestId, expectedRevision: sourceAssistant.revision + 1,
    }), error => error && error.statusCode === 409);
    assert.equal(await prisma.agentChatSession.count({ where: { userId: owner.id, branchRequestKey: requestId } }), 0);
  });

  await check('active 消息返回 409 且不复制处理中前缀', async () => {
    await assert.rejects(createAgentBranch(owner.id, source.id, {
      sourceMessageId: activeAssistant.id, mode: 'continue', requestId: randomUUID(),
    }), error => error && error.statusCode === 409);
  });

  let retryResponse;
  await check('retry 失败助手只保留前缀并回填紧邻用户草稿', async () => {
    retryResponse = await createAgentBranch(owner.id, source.id, {
      sourceMessageId: retryAssistant.id, mode: 'retry', requestId: randomUUID(), expectedRevision: retryAssistant.revision,
    });
    assert.equal(retryResponse.messages.length, 2);
    assert.deepEqual(retryResponse.messages.map(message => message.content), [sourceUser.content, sourceAssistant.content]);
    assert.equal(retryResponse.session.branch.draft.content, retryUser.content);
    assert.ok(retryResponse.session.branch.draft.attachments.some(item => item.id === attachment.id));
  });

  let editResponse;
  await check('edit 用户消息只保留其前缀并回填用户草稿', async () => {
    editResponse = await createAgentBranch(owner.id, source.id, {
      sourceMessageId: editUser.id, mode: 'edit', requestId: randomUUID(), expectedRevision: editUser.revision,
    });
    assert.equal(editResponse.messages.length, 4);
    assert.deepEqual(editResponse.messages.map(message => message.content), [sourceUser.content, sourceAssistant.content, retryUser.content, retryAssistant.content]);
    assert.equal(editResponse.session.branch.draft.content, editUser.content);
    assert.equal(editResponse.session.branch.prefixCount, undefined, 'prefixCount 只在 branchMeta，不泄露为 DTO 字段');
  });

  await check('其他用户访问源会话返回 404', async () => {
    const response = await call(base, `/api/agent/sessions/${source.id}/branches`, {
      token: otherToken,
      body: { sourceMessageId: sourceAssistant.id, mode: 'continue', requestId: randomUUID() },
    });
    assert.equal(response.status, 404);
  });

  await check('源消息与源会话不匹配返回 404', async () => {
    const foreignSession = await prisma.agentChatSession.create({ data: { userId: owner.id, title: 'foreign source fixture' } });
    const foreignMessage = await prisma.agentChatMessage.create({ data: { sessionId: foreignSession.id, position: 0, role: 'user', content: 'foreign', status: 'completed', textOffset: 7 } });
    await assert.rejects(createAgentBranch(owner.id, source.id, {
      sourceMessageId: foreignMessage.id, mode: 'edit', requestId: randomUUID(),
    }), error => error && error.statusCode === 404);
  });

  await check('事务中途失败回滚会话和已复制消息', async () => {
    const requestId = randomUUID();
    const copiedBefore = await prisma.agentChatMessage.count({
      where: { sessionId: { not: source.id }, session: { userId: owner.id }, content: { in: [sourceUser.content, sourceAssistant.content] } },
    });
    const originalTransaction = prisma.$transaction.bind(prisma);
    let creates = 0;
    const wrappedTransaction = async callback => originalTransaction(async tx => {
      const wrappedMessageDelegate = new Proxy(tx.agentChatMessage, {
        get(target, property, receiver) {
          const value = Reflect.get(target, property, receiver);
          if (property === 'create') {
            return async (...args) => {
              creates += 1;
              if (creates === 2) throw new Error('branch verification injected message failure');
              return value.apply(target, args);
            };
          }
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
      return callback(new Proxy(tx, {
        get(target, property, receiver) {
          if (property === 'agentChatMessage') return wrappedMessageDelegate;
          const value = Reflect.get(target, property, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }));
    });
    prisma.$transaction = wrappedTransaction;
    try {
      await assert.rejects(createAgentBranch(owner.id, source.id, {
        sourceMessageId: sourceAssistant.id, mode: 'continue', requestId: requestId,
      }), /branch verification injected message failure/);
    } finally {
      prisma.$transaction = originalTransaction;
    }
    assert.equal(creates, 2);
    assert.equal(await prisma.agentChatSession.count({ where: { userId: owner.id, branchRequestKey: requestId } }), 0);
    assert.equal(await prisma.agentChatMessage.count({ where: { sessionId: { not: source.id }, session: { userId: owner.id }, content: { in: [sourceUser.content, sourceAssistant.content] } } }), copiedBefore, '事务失败不得留下部分复制消息');
  });

  const sourceAfter = await sessionSnapshot(source.id);
  assert.deepEqual(sourceAfter, sourceBefore, '分支创建不得改变源消息深度快照');
  assert.equal(await prisma.agentChatMessage.count({ where: { sessionId: source.id } }), sourceMessageCountBefore);
  assert.equal(await prisma.agentChatImage.count({ where: { message: { sessionId: source.id } } }), sourceImageCountBefore);
  assert.equal(await relationAttachmentCount(source.id), sourceAttachmentCountBefore);
  assert.equal(await prisma.generatedImage.count({ where: { userId: owner.id } }), generationCountBefore);
  assert.ok(await prisma.generatedImage.findUnique({ where: { id: generation.id } }));
  results.push({ name: '源父消息、子图片、附件消息关联和 generation 全程保持不变', passed: true });

  await check('首条新消息受理后 draft 不再回填（直接插入已受理 fixture）', async () => {
    const branchId = editResponse.session.id;
    await prisma.agentChatMessage.create({ data: { sessionId: branchId, position: editResponse.messages.length, role: 'user', content: editResponse.session.branch.draft.content, status: 'completed', textOffset: editResponse.session.branch.draft.content.length } });
    const { getAgentSession } = require('../../dist/services/agent/session-service');
    const afterAccepted = await getAgentSession(owner.id, branchId);
    assert.equal(afterAccepted.session.branch.draft, undefined);
  });

  await check('删除源会话后分支文本附件仍可读取且同 key 可重放', async () => {
    await prisma.agentChatSession.delete({ where: { id: source.id } });
    const { getAgentSession } = require('../../dist/services/agent/session-service');
    const preserved = await getAgentSession(owner.id, continueBranchId);
    assert.deepEqual(preserved.messages.map(message => message.content), [sourceUser.content, sourceAssistant.content]);
    assert.ok(preserved.messages[0].attachments.some(item => item.id === attachment.id));
    const replayed = await createAgentBranch(owner.id, source.id, {
      sourceMessageId: sourceAssistant.id, mode: 'continue', requestId: continueRequestId, expectedRevision: sourceAssistant.revision,
    });
    assert.equal(replayed.session.id, continueBranchId);
    assert.equal(await prisma.chatAttachment.count({ where: { id: attachment.id, userId: owner.id } }), 1);
    assert.equal(await prisma.generatedImage.count({ where: { id: generation.id } }), 1);
  });

  assert.equal(providerCalls, 0, '分支验收不得调用供应商');
  console.log(JSON.stringify({ postgresql: true, redis: true, paidProvider: false, providerCalls, passed: results.length, failed: 0, skipped: 0, results }, null, 2));
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await stopAgentEvents().catch(() => undefined);
  if (api) {
    api.closeAllConnections?.();
    await new Promise(resolve => api.close(() => resolve()));
  }
  await prisma.$disconnect();
});
