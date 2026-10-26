// Disposable in-memory preview only. No database writes or paid model requests.
const { randomUUID } = require('node:crypto');
const { parseChatAttachment } = require('../backend/dist/services/chatAttachmentParser.js');
const attachments = new Map();
const sessions = new Map();
let usedBytes = 0;
async function body(req, limit = 65536) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > limit) throw new Error('文件太大'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
const json = (res, value, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value)); };
const event = (res, name, value) => res.write('event: ' + name + '\ndata: ' + JSON.stringify(value) + '\n\n');
function fileViews(ids = []) { return ids.map(id => { const value = attachments.get(id); if (!value) throw new Error('演示附件已失效，请重新上传'); return value.view; }); }
function applyPreviewSessionPatch(session, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('无效的会话修改');
  if (Object.hasOwn(input, 'title')) {
    if (typeof input.title !== 'string') throw new Error('会话名称必须是文本');
  }
  if (Object.hasOwn(input, 'provider')) {
    if (typeof input.provider !== 'string') throw new Error('供应商必须是文本');
  }
  if (Object.hasOwn(input, 'model')) {
    if (typeof input.model !== 'string') throw new Error('模型必须是文本');
  }
  if (Object.hasOwn(input, 'title')) session.title = input.title;
  if (Object.hasOwn(input, 'provider')) session.provider = input.provider;
  if (Object.hasOwn(input, 'model')) session.model = input.model;
}
async function handleChatPreview(req, res, agentSessions, agentDetail) {
  const url = new URL(req.url, 'http://localhost'); const route = url.pathname;
  const uploads = route.startsWith('/api/chat-attachments');
  const agentPost = route.startsWith('/api/agent/sessions') && ['POST', 'PATCH'].includes(req.method);
  if (!uploads && !agentPost) return false;
  if (req.headers.authorization !== 'Bearer preview-fixture-token') { json(res, { error: '请登录预览账号' }, 401); return true; }
  try {
    if (route === '/api/chat-attachments' && req.method === 'POST') {
      const bytes = await body(req, 8 * 1024 * 1024);
      if (usedBytes + bytes.length > 40 * 1024 * 1024) throw new Error('演示附件空间已满，请重启预览服务');
      const parsed = await parseChatAttachment(bytes, decodeURIComponent(req.headers['x-file-name'] || ''));
      const view = { id: randomUUID(), name: parsed.name, mimeType: parsed.mimeType, kind: parsed.kind, size: bytes.length, truncated: parsed.truncated };
      attachments.set(view.id, { view, bytes, preview: parsed.preview }); usedBytes += bytes.length;
      json(res, view, 201); return true;
    }
    if (uploads && req.method === 'GET') {
      const [, , , id, variant] = route.split('/'); const record = attachments.get(id);
      if (!record || !['preview', 'content'].includes(variant)) throw new Error('演示附件已失效，请重新上传');
      res.writeHead(200, { 'Content-Type': variant === 'preview' ? 'image/jpeg' : record.view.mimeType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(variant === 'preview' ? record.preview : record.bytes); return true;
    }
    const input = JSON.parse((await body(req)).toString());
    if (route === '/api/agent/sessions') {
      const session = { id: randomUUID(), title: input.title || '', provider: input.model || 'lang:gpt-5-mini', model: 'gpt-5-mini', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messageCount: 0, lastMessagePreview: '' };
      agentSessions.unshift(session); sessions.set(session.id, []); json(res, session, 201); return true;
    }
    const sessionId = route.split('/')[4]; const detail = agentDetail(sessionId); const session = detail.session;
    if (req.method === 'PATCH') { applyPreviewSessionPatch(session, input); json(res, session); return true; }
    if (route.endsWith('/messages')) {
      const files = fileViews(input.attachmentIds); const content = input.content || '请查看我上传的附件';
      const base = { status: 'completed', error: '', images: [], imageCount: 0, createdAt: new Date().toISOString(), completedAt: new Date().toISOString(), provider: '', model: '' };
      const user = { ...base, id: randomUUID(), role: 'user', content, attachments: files };
      const answer = { ...base, id: randomUUID(), role: 'assistant', model: '本地演示', content: files.length ? '已收到 ' + files.length + ' 个附件：' + files.map(file => file.name).join('、') + '。\n\n这是本地演示，正式环境会把图片和文档文字交给所选模型，支持结合参考图出图。' : '这是本地演示回复。你可以继续上传图片或文档，体验附件发送和文件空间。' };
      sessions.set(sessionId, [...detail.messages, user, answer]); session.messageCount += 2; session.title ||= content.slice(0, 30); session.lastMessagePreview = answer.content.slice(0, 60);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      event(res, 'start', { messageId: answer.id, userMessageId: user.id, position: detail.messages.length + 1, model: answer.model, provider: '' });
      event(res, 'delta', { text: answer.content }); event(res, 'done', { messageId: answer.id, content: answer.content, imageCount: 0, status: 'completed' }); res.end(); return true;
    }
    json(res, { error: '此操作未接入演示服务' }, 400);
  } catch (error) { json(res, { error: error.message }, 400); }
  return true;
}
module.exports = { handleChatPreview, sessions, fileViews, applyPreviewSessionPatch };
