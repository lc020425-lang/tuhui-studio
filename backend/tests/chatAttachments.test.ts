import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { zipSync, strToU8 } from 'fflate';
import express from 'express';
import request from 'supertest';
const db = vi.hoisted(() => ({ findMany: vi.fn(), aggregate: vi.fn(), create: vi.fn(), transaction: vi.fn() }));
vi.mock('../src/utils/prisma', () => ({ prisma: { chatAttachment: { findMany: db.findMany }, $transaction: db.transaction } }));
vi.mock('../src/services/imageStorage', () => ({ getUploadDirectory: () => path.join(os.tmpdir(), 'public-chat-test-uploads') }));
vi.mock('../src/middleware/auth', () => ({ userAuthMiddleware: (req: express.Request & { userId?: string }, res: express.Response, next: express.NextFunction) => { if (!req.headers.authorization) return res.status(401).json({ error: '请登录' }); req.userId = req.headers.authorization; next(); }, requireUserPermission: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next() }));
vi.mock('../src/middleware/rateLimits', () => ({ agentChatRateLimit: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next() }));
import { parseChatAttachment } from '../src/services/chatAttachmentParser';
import { attachmentPath, hydrateAttachmentMessages, ownedChatAttachments, parseAttachmentIds, saveChatAttachment } from '../src/services/chatAttachments';
import { chatAttachmentsRouter } from '../src/routes/chatAttachments';
import { buildAgentMessages } from '../src/services/agent/context-builder';
import { buildStreamRequest } from '../src/services/agent/provider-adapters';
import { parseCompanionInput } from '../src/services/companionChat';
const directory = await mkdtemp(path.join(os.tmpdir(), 'tuhui-attachments-'));
const png = await sharp({ create: { width: 4, height: 3, channels: 4, background: '#dd5522' } }).png().toBuffer();
const photo = { id: randomUUID(), userId: 'alice', name: 'photo.png', mimeType: 'image/png', kind: 'image', size: png.length, text: '', storageDir: directory, truncated: false, createdAt: new Date() };
const document = { ...photo, id: randomUUID(), name: 'brief.txt', mimeType: 'text/plain', kind: 'document', text: '保留产品品牌与红色杯盖' };
await writeFile(attachmentPath(photo, true), (await parseChatAttachment(png, photo.name)).preview!);
await writeFile(attachmentPath(document), Buffer.from(document.text));
beforeEach(() => {
  vi.clearAllMocks();
  db.findMany.mockImplementation(async ({ where }) => [photo, document].filter(item => item.userId === where.userId && where.id.in.includes(item.id)));
  db.aggregate.mockResolvedValue({ _sum: { size: 0 } }); db.create.mockImplementation(async ({ data }) => data);
  db.transaction.mockImplementation(async work => work({ $queryRaw: vi.fn(), chatAttachment: { aggregate: db.aggregate, create: db.create } }));
});
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });
function pdf(text = 'Hello attachment') {
  const stream = 'BT /F1 12 Tf 50 100 Td (' + text + ') Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream'];
  let value = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(value)); value += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'; });
  const xref = Buffer.byteLength(value);
  value += 'xref\n0 6\n0000000000 65535 f \n' + offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('') + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF';
  return Buffer.from(value);
}
describe('private attachment parsing', () => {
  it('normalizes valid pictures and rejects disguised/oversized files', async () => {
    const parsed = await parseChatAttachment(png, 'photo.png');
    expect(parsed.kind).toBe('image'); expect((await sharp(parsed.preview).metadata()).format).toBe('jpeg');
    await expect(parseChatAttachment(png, 'photo.jpg')).rejects.toMatchObject({ statusCode: 400 });
    await expect(parseChatAttachment(Buffer.from('<svg/>'), 'photo.png')).rejects.toMatchObject({ statusCode: 400 });
    await expect(parseChatAttachment(Buffer.alloc(8 * 1024 * 1024 + 1), 'photo.png')).rejects.toMatchObject({ statusCode: 413 });
  });
  it('extracts a real PDF in the isolated parser', async () => { expect(await parseChatAttachment(pdf(), 'brief.pdf')).toMatchObject({ kind: 'document', text: 'Hello attachment', truncated: false }); });
  it('reads DOCX paragraphs and entities, rejecting zip bombs and wrong formats', async () => {
    const zip = (xml: string) => Buffer.from(zipSync({ 'word/document.xml': strToU8(xml) }));
    expect(await parseChatAttachment(zip('<w:document><w:p><w:t>杯子 &amp; Logo</w:t></w:p><w:p><w:t>第二行</w:t></w:p></w:document>'), 'brief.docx')).toMatchObject({ text: '杯子 & Logo\n第二行' });
    await expect(parseChatAttachment(zip('x'.repeat(4 * 1024 * 1024 + 1)), 'bomb.docx')).rejects.toMatchObject({ statusCode: 400 });
    await expect(parseChatAttachment(Buffer.from('%PDF-broken'), 'broken.pdf')).rejects.toMatchObject({ statusCode: 400 });
    await expect(parseChatAttachment(Buffer.from('x'), 'broken.docx')).rejects.toMatchObject({ statusCode: 400 });
  });
  it('accepts UTF-8 documents and explicitly marks truncation', async () => {
    for (const name of ['brief.txt', 'brief.md', 'brief.csv']) expect(await parseChatAttachment(Buffer.from('中文资料'), name)).toMatchObject({ text: '中文资料' });
    expect(await parseChatAttachment(Buffer.from('x'.repeat(24001)), 'long.md')).toMatchObject({ text: 'x'.repeat(24000), truncated: true });
    await expect(parseChatAttachment(Buffer.from('{bad}'), 'bad.json')).rejects.toMatchObject({ statusCode: 400 });
    await expect(parseChatAttachment(Buffer.from([0xff, 0xfe]), 'bad.txt')).rejects.toMatchObject({ statusCode: 400 });
    await expect(parseChatAttachment(Buffer.from('abc'), 'evil.html')).rejects.toMatchObject({ statusCode: 400 });
  });
});
describe('attachment authorization and model context', () => {
  it('requires ownership, validates IDs, and only exposes safe metadata', async () => {
    expect(() => parseAttachmentIds([photo.id, photo.id])).toThrow();
    expect(() => parseAttachmentIds(['../../secret'])).toThrow();
    await expect(ownedChatAttachments('bob', [photo.id])).rejects.toMatchObject({ statusCode: 404 });
    const previous = process.env.CHAT_ATTACHMENT_DIR; process.env.CHAT_ATTACHMENT_DIR = directory;
    try { const saved = await saveChatAttachment('alice', Buffer.from('private text'), 'brief.txt'); expect(saved).not.toHaveProperty('text'); expect(saved).not.toHaveProperty('storageDir'); expect(saved).not.toHaveProperty('userId'); } finally { if (previous === undefined) delete process.env.CHAT_ATTACHMENT_DIR; else process.env.CHAT_ATTACHMENT_DIR = previous; }
  });
  it('hydrates pictures and document text after history reload and rejects text-only models', async () => {
    const messages = buildAgentMessages([{ role: 'user', content: '看这张产品照片', attachmentIds: [photo.id, document.id] }], '帮我写提示词');
    const hydrated = await hydrateAttachmentMessages('alice', messages, true);
    expect(JSON.stringify(hydrated)).toContain('data:image/jpeg;base64,'); expect(JSON.stringify(hydrated)).toContain(document.text);
    expect(JSON.stringify(hydrated)).not.toContain('storageDir');
    await expect(hydrateAttachmentMessages('alice', messages, false)).rejects.toMatchObject({ statusCode: 400 });
  });
  it('keeps a reused current image ahead of older pictures when limiting context', async () => {
    const copies = Array.from({ length: 5 }, () => ({ ...photo, id: randomUUID() }));
    const preview = (await parseChatAttachment(png, photo.name)).preview!;
    await Promise.all(copies.map(item => writeFile(attachmentPath(item, true), preview)));
    db.findMany.mockResolvedValue(copies);
    const messages = copies.map(item => ({ role: 'user' as const, content: '看图', attachmentIds: [item.id] }));
    messages.push({ role: 'user', content: '回到第一张图', attachmentIds: [copies[0].id] });
    const hydrated = await hydrateAttachmentMessages('alice', messages, true);
    expect(JSON.stringify(hydrated.at(-1)?.content)).toContain('image_url');
    expect(JSON.stringify(hydrated[1].content)).not.toContain('image_url');
  });
  it('never trusts client supplied file text or attaches files to assistant messages', () => {
    const parsed = parseCompanionInput({ messages: [{ role: 'user', content: '', attachmentIds: [document.id], text: 'fake', url: 'https://evil.test' }] });
    expect(parsed.messages[0]).toEqual({ role: 'user', content: '请查看我上传的附件', attachmentIds: [document.id] });
    expect(() => parseCompanionInput({ messages: [{ role: 'assistant', content: 'x', attachmentIds: [photo.id] }, { role: 'user', content: 'hi' }] })).toThrow();
  });
  it.each(['openai-messages', 'google-gemini', 'anthropic-messages'] as const)('forwards actual image bytes through %s streaming', async apiProtocol => {
    const messages = await hydrateAttachmentMessages('alice', [{ role: 'user', content: '看图', attachmentIds: [photo.id] }], true);
    const result = buildStreamRequest({ resolved: { apiProtocol, model: 'test', selection: 'test', provider: 'test', apiKey: 'unused', baseUrl: 'https://unused.test' }, messages, onDelta() {} });
    const payload = JSON.stringify(result.body); const pixels = (messages[0].content as Array<{ type: string; image_url?: { url: string } }>).find(part => part.type === 'image_url')!.image_url!.url.split(',')[1];
    expect(payload).toContain(pixels); expect(payload).toContain('看图');
  });
});
describe('private download routes', () => {
  const app = express(); app.use('/api/chat-attachments', chatAttachmentsRouter); app.use((error: Error & { statusCode?: number; status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => res.status(error.statusCode || error.status || 500).json({ error: error.message }));
  it('rejects unauthenticated upload before parsing its bytes', async () => { expect((await request(app).post('/api/chat-attachments').set('Content-Type', 'application/octet-stream').send(Buffer.from('hello'))).status).toBe(401); });
  it('cannot download another account attachment or bypass authentication', async () => {
    expect((await request(app).get('/api/chat-attachments/' + document.id + '/content')).status).toBe(401);
    expect((await request(app).get('/api/chat-attachments/' + document.id + '/content').set('Authorization', 'bob')).status).toBe(404);
    const response = await request(app).get('/api/chat-attachments/' + document.id + '/content').set('Authorization', 'alice');
    expect(response.status).toBe(200); expect(response.text).toBe(document.text); expect(response.headers['content-disposition']).toContain('attachment'); expect(response.headers['cache-control']).toContain('no-store');
  });
});
