import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { appendSourceFooter, extractInlineSources, ReplySourceFilter } from '../src/services/agent/reply-sources';
import { agentProviderAdapter } from '../src/services/agent/provider-adapters';

vi.mock('../src/services/aiProviders/proxyFetch', () => ({ outboundFetch: vi.fn(), getGlobalOutboundProxyUrl: () => '' }));
vi.mock('../src/utils/prisma', () => ({ prisma: {} }));

import { outboundFetch } from '../src/services/aiProviders/proxyFetch';
import { streamLanguageChat } from '../src/services/agent/provider-stream';
import { addTraceSource, readAgentTrace } from '../src/services/agent/message-state';
import { redactLogValue } from '../src/utils/logger';
import { verifiedNativeWebSearch, parseCapabilityVerification } from '../src/services/languageCapabilities';
import { serialiseProvider, verificationForSave } from '../src/services/providerConfiguration';
import { pinAttachmentCleanup, removeAttachmentCleanup } from '../src/services/chatAttachments';

const resolved = { provider: 'fixture', selection: 'fixture::alias', model: 'alias', apiKey: 'fixture-key-only', baseUrl: 'https://fixture.invalid/v1', apiProtocol: 'openai-messages' as const };
const messages = [{ role: 'user' as const, content: 'fixture' }];

describe('Agent增量治理离线fixture', () => {
  it('任意chunk切割与最终清洗一致且保留代码围栏', () => {
    const text = '参考[文档](https://fixture.invalid/path_(a))，裸链 https://fixture.invalid/b。\n```ts\nconst url = "https://code.invalid";\n```\n结束';
    const expected = extractInlineSources(text);
    for (let width = 1; width < 16; width += 1) {
      const filter = new ReplySourceFilter();
      let rendered = '';
      for (let index = 0; index < text.length; index += width) {
        rendered += filter.push(text.slice(index, index + width));
        const outsideCode = rendered.split('```')[0];
        expect(outsideCode).not.toContain('https://');
      }
      rendered += filter.flush();
      expect(rendered).toBe(expected.body);
      expect(filter.sources).toEqual(expected.sources);
    }
  });

  it('原生搜索的双括号引用跨分块后不留下空链接', () => {
    const text = '来源 [[1]](https://www.w3.org/about/)。';
    for (const width of [1, 2, 7, text.length]) {
      const filter = new ReplySourceFilter(); let body = '';
      for (let i = 0; i < text.length; i += width) body += filter.push(text.slice(i, i + width));
      body += filter.flush();
      expect(body).not.toContain(']()');
      expect(body).not.toContain('http');
      expect(filter.sources.map(source => source.url)).toEqual(['https://www.w3.org/about/']);
    }
  });
  it('无换行普通正文立即产生增量', () => {
    const filter = new ReplySourceFilter();
    expect(filter.push('这是一段没有换行的普通正文')).toBe('这是一段没有换行的普通正文');
    expect(filter.push('继续正常输出')).toBe('继续正常输出');
    expect(filter.flush()).toBe('');
  });

  it('web_search明确验证启用未知别名，GPT名称不绕过未验证', () => {
    const capabilities = { textToImage: false, imageToImage: false, strength: false, text: true, nativeWebSearch: true };
    const verification = { status: 'verified' as const, protocol: 'openai-messages', verifiedAt: '2026-10-29T00:00:00.000Z', checkedActions: ['web_search'], errorCode: null };
    expect(verifiedNativeWebSearch('openai-messages', { capabilities, capabilityVerification: verification })).toBe(true);
    expect(verifiedNativeWebSearch('openai-messages', { capabilities })).toBe(false);
    expect(verifiedNativeWebSearch('google-gemini', { capabilities, capabilityVerification: verification })).toBe(false);
    expect(parseCapabilityVerification('{invalid', ['gpt-fixture'], 'openai-messages')['gpt-fixture'].status).toBe('unverified');
    const provider = serialiseProvider({ provider: 'custom-fixture1234', displayName: 'fixture', apiKey: '', isActive: false, models: '["unknown-alias"]', capabilities: JSON.stringify({ 'unknown-alias': capabilities }), apiProtocol: 'openai-messages', baseUrl: 'https://fixture.invalid', capabilityVerification: JSON.stringify({ 'unknown-alias': verification }) });
    expect(provider.capabilityVerification['unknown-alias']).toEqual(verification);
    expect(provider.capabilities['unknown-alias'].nativeWebSearch).toBe(true);
    expect(provider.apiKey).toBe('');
  });

  it('连接能力改变失效、空密钥无变更保留验证', () => {
    const capabilities = { textToImage: false, imageToImage: false, strength: false, text: true, nativeWebSearch: true };
    const verified = { status: 'verified', protocol: 'openai-messages', verifiedAt: '2026-10-29T00:00:00.000Z', checkedActions: ['web_search'], errorCode: null };
    const existing = { baseUrl: 'https://fixture.invalid', apiProtocol: 'openai-messages', capabilities: JSON.stringify({ alias: capabilities }), capabilityVerification: JSON.stringify({ alias: verified }) };
    const input = { existing, models: ['alias'], protocol: 'openai-messages', capabilities: { alias: capabilities }, baseUrl: existing.baseUrl, credentialChanged: false, submitted: undefined };
    expect(verificationForSave(input).alias.status).toBe('verified');
    expect(verificationForSave({ ...input, credentialChanged: true }).alias.status).toBe('unverified');
    expect(verificationForSave({ ...input, baseUrl: 'https://other.invalid' }).alias.status).toBe('unverified');
  });

  it('来源不截8条且正文链接不冒充搜索证据', () => {
    const trace = readAgentTrace('[]');
    for (let index = 0; index < 14; index += 1) addTraceSource(trace, { title: `来源${index}`, url: `https://fixture.invalid/${index}` }, 'provider_search');
    addTraceSource(trace, { title: '重复', url: 'https://fixture.invalid/0' }, 'text_link');
    expect(trace.sources).toHaveLength(14);
    expect(trace.sourceEvents).toHaveLength(15);
    expect(trace.sources[0].type).toBe('provider_search');
    expect(appendSourceFooter('正文', trace.sources).match(/\]\(/g)).toHaveLength(14);
  });

  it('丢弃隐藏推理，仅返回显式公开摘要', () => {
    const adapter = agentProviderAdapter('openai-messages');
    expect(adapter.parse(JSON.stringify({ type: 'response.reasoning_text.delta', delta: 'hidden-fixture' }))).toEqual([]);
    expect(adapter.parse(JSON.stringify({ type: 'response.reasoning_summary_text.delta', delta: 'public-fixture' }))).toEqual([{ type: 'summary', text: 'public-fixture' }]);
  });

  it('非SSE Responses JSON复用正文和全部来源且仅一个POST', async () => {
    vi.mocked(outboundFetch).mockReset();
    vi.mocked(outboundFetch).mockResolvedValue(new Response(JSON.stringify({ status: 'completed', output: [{ type: 'web_search_call', action: { type: 'open_page', url: 'https://fixture.invalid/source' } }, { type: 'message', content: [{ type: 'output_text', text: '正文' }] }] }), { headers: { 'content-type': 'application/json' } }));
    const onSource = vi.fn();
    const result = await streamLanguageChat({ resolved, messages, onDelta: vi.fn(), onSource });
    expect(result.content).toBe('正文');
    expect(onSource).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://fixture.invalid/source' }));
    expect(outboundFetch).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'incomplete'])('非SSE %s不重发', async status => {
    vi.mocked(outboundFetch).mockReset();
    vi.mocked(outboundFetch).mockResolvedValue(new Response(JSON.stringify({ status, output_text: 'partial' }), { headers: { 'content-type': 'application/json' } }));
    await expect(streamLanguageChat({ resolved, messages, onDelta: vi.fn() })).rejects.toThrow('未完成');
    expect(outboundFetch).toHaveBeenCalledTimes(1);
  });

  it('流EOF无完成事件失败且不重发', async () => {
    vi.mocked(outboundFetch).mockReset();
    vi.mocked(outboundFetch).mockResolvedValue(new Response('data: {"choices":[{"delta":{"content":"半截"}}]}\n\n', { headers: { 'content-type': 'text/event-stream' } }));
    const onDelta = vi.fn();
    await expect(streamLanguageChat({ resolved, messages, onDelta })).rejects.toThrow('中断');
    expect(onDelta).toHaveBeenCalledWith('半截');
    expect(outboundFetch).toHaveBeenCalledTimes(1);
  });

  it('required未验证时不产生任何上游POST', async () => {
    vi.mocked(outboundFetch).mockReset();
    await expect(streamLanguageChat({ resolved, messages, onDelta: vi.fn(), webSearch: 'required' })).rejects.toMatchObject({ statusCode: 400 });
    expect(outboundFetch).not.toHaveBeenCalled();
  });

  it('附件清单仅清受信任fixture根且缺文件幂等', async () => {
    const temporary = await mkdtemp(path.join(os.tmpdir(), 'tuhui-agent-fixture-'));
    const root = path.join(temporary, 'attachments');
    const outside = path.join(temporary, 'outside');
    const previousRoot = process.env.CHAT_ATTACHMENT_DIR;
    const previousTrusted = process.env.CHAT_ATTACHMENT_TRUSTED_ROOTS;
    const id = randomUUID();
    try {
      await mkdir(root); await mkdir(outside);
      process.env.CHAT_ATTACHMENT_DIR = root;
      delete process.env.CHAT_ATTACHMENT_TRUSTED_ROOTS;
      await writeFile(path.join(outside, id + '.bin'), 'outside-fixture');
      await expect(pinAttachmentCleanup({ id, storageDir: outside })).rejects.toThrow('受信任');
      expect(await readFile(path.join(outside, id + '.bin'), 'utf8')).toBe('outside-fixture');
      await writeFile(path.join(root, id + '.bin'), 'original-fixture');
      await writeFile(path.join(root, id + '.jpg'), 'preview-fixture');
      const pinned = await pinAttachmentCleanup({ id, storageDir: root });
      expect(pinned.canonicalRoot).toBe(root);
      await removeAttachmentCleanup(pinned);
      await removeAttachmentCleanup(pinned);
      await expect(readFile(path.join(root, id + '.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      if (previousRoot === undefined) delete process.env.CHAT_ATTACHMENT_DIR; else process.env.CHAT_ATTACHMENT_DIR = previousRoot;
      if (previousTrusted === undefined) delete process.env.CHAT_ATTACHMENT_TRUSTED_ROOTS; else process.env.CHAT_ATTACHMENT_TRUSTED_ROOTS = previousTrusted;
      await rm(temporary, { recursive: true, force: true });
    }
  });

  it('递归日志脱敏凭据、私有URL和附件正文', () => {
    const redacted = JSON.stringify(redactLogValue({ token: 'fixture-token', nested: { authorization: 'Bearer secret-fixture', sourceImage: 'fixture-base64', prompt: 'fixture-private-prompt', endpoint: 'https://fixture.invalid/private?token=fixture-token' }, message: 'api_key=fixture-secret Bearer fixture-bearer' }));
    expect(redacted).not.toContain('fixture-token');
    expect(redacted).not.toContain('fixture-secret');
    expect(redacted).not.toContain('fixture-bearer');
    expect(redacted).not.toContain('fixture-base64');
    expect(redacted).not.toContain('fixture-private-prompt');
  });
});
