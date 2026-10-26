import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { AttachmentQueue, uploadChatAttachment } from '../src/services/chatAttachments';
import { useChatAttachments } from '../src/hooks/useChatAttachments';
import { AgentComposer } from '../src/components/agent/AgentComposer';
import { useUserStore } from '../src/store';
import { createCompanionFetch } from '../src/services/companion';
const file = new File(['保留杯身商标'], 'brief.txt', { type: 'text/plain' });
const attachment = { id: '11111111-1111-4111-8111-111111111111', name: file.name, mimeType: file.type, kind: 'document' as const, size: file.size, truncated: false };
const response = () => new Response(JSON.stringify(attachment), { status: 201, headers: { 'Content-Type': 'application/json' } });
const initialUser = useUserStore.getState();
beforeEach(() => { useUserStore.setState({ userId: 'alice', token: 'alice-token' }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); useUserStore.setState(initialUser); });
describe('shared attachment uploads', () => {
  it('sends raw bytes and encoded filenames, never client supplied extracted text', async () => {
    const request = vi.fn().mockResolvedValue(response());
    expect(await uploadChatAttachment(file, request)).toEqual(attachment);
    expect(request).toHaveBeenCalledWith('/api/chat-attachments', expect.objectContaining({ method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'brief.txt' } }));
    await expect(uploadChatAttachment(new File(['x'], 'evil.html'), request)).rejects.toThrow('支持');
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('blocks send until all uploads finish, supports retry, and enforces four files', async () => {
    const request = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: '稍后重试' }), { status: 429 })).mockImplementation(async () => response());
    const queue = new AttachmentQueue(request, vi.fn()); queue.add([file]);
    expect(queue.blocked).toBe(true);
    await waitFor(() => expect(queue.items[0].status).toBe('error'));
    expect(queue.items[0].error).toBe('稍后重试'); queue.retry(queue.items[0].key);
    await waitFor(() => expect(queue.ready).toEqual([attachment]));
    queue.add([file, file, file, file]); expect(queue.items).toHaveLength(4); expect(queue.error).toContain('最多 4');
    queue.dispose();
  });
  it('aborts removed files and ignores late upload results', async () => {
    let resolve!: (value: Response) => void;
    const request = vi.fn().mockImplementation(() => new Promise<Response>(done => { resolve = done; }));
    const queue = new AttachmentQueue(request, vi.fn()); queue.add([file]); const signal = request.mock.calls[0][1].signal;
    queue.remove(queue.items[0].key); expect(signal.aborted).toBe(true);
    resolve(response()); await new Promise(done => setTimeout(done, 0)); expect(queue.ready).toEqual([]); queue.dispose();
  });
  it('authenticates private files, refuses cross-origin URLs, and discards responses after account switches', async () => {
    const request = vi.fn().mockResolvedValue(response()); const fetcher = createCompanionFetch('alice', 'alice-token', request);
    await fetcher('/api/chat-attachments/' + attachment.id + '/content');
    expect(new Headers(request.mock.calls[0][1].headers).get('Authorization')).toBe('Bearer alice-token');
    await expect(fetcher('https://example.com/api/chat-attachments')).rejects.toThrow();
    request.mockImplementationOnce(async () => { useUserStore.setState({ userId: 'bob', token: 'bob-token' }); return response(); });
    await expect(fetcher('/api/chat-attachments')).rejects.toMatchObject({ name: 'AbortError' });
  });
});
describe('Agent attachment composer', () => {
  it('survives StrictMode, enables an attachment-only message, and removes a draft', async () => {
    const request = vi.fn().mockImplementation(async () => response()); vi.stubGlobal('fetch', request);
    const send = vi.fn();
    function Composer() { const { queue } = useChatAttachments(); return <AgentComposer attachments={queue} text="" onTextChange={() => {}} streaming={false} disabled={false} modelsLoading={false} onSend={send} onStop={() => {}} />; }
    render(<StrictMode><Composer /></StrictMode>);
    fireEvent.change(document.querySelector('input[type=file]')!, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByRole('button', { name: '发送消息' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '发送消息' })); expect(send).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '移除附件 brief.txt' })); expect(screen.getByRole('button', { name: '发送消息' })).toBeDisabled();
  });
  it('accepts paste and drop without discarding text-only paste', async () => {
    const queue = new AttachmentQueue(vi.fn().mockImplementation(async () => response()), vi.fn());
    render(<AgentComposer attachments={queue} text="" onTextChange={() => {}} streaming={false} disabled={false} modelsLoading={false} onSend={() => {}} onStop={() => {}} />);
    const input = screen.getByRole('textbox', { name: '给 AI 助手的消息' });
    fireEvent.paste(input, { clipboardData: { files: [file] } });
    await waitFor(() => expect(queue.ready).toHaveLength(1));
    fireEvent.drop(document.querySelector('.composer')!, { dataTransfer: { files: [file] } });
    await waitFor(() => expect(queue.ready).toHaveLength(2));
    queue.dispose();
  });
});
