import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DafeiyuAssistant } from '../src/vendor/dafeiyu/widget';
let widgets: DafeiyuAssistant[] = [];
const request = vi.fn();
function mount(storageKey = 'fish-test:one') {
  const widget = new DafeiyuAssistant();
  widget.configure({ endpoint: '/api/companion/chat', configEndpoint: '/api/companion/config', assetsBase: '/dafeiyu/pet/', storageKey, lockedEndpoint: true, fetcher: request, motion: false, size: 'small', bottomInset: 76 });
  document.body.append(widget); widgets.push(widget); return widget;
}
function click(widget: DafeiyuAssistant, selector: string) { widget.shadowRoot!.querySelector<HTMLButtonElement>(selector)!.click(); }
async function send(widget: DafeiyuAssistant, text: string) {
  widget.shadowRoot!.querySelector<HTMLTextAreaElement>('textarea')!.value = text;
  widget.shadowRoot!.querySelector('form.composer')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(widget.shadowRoot!.querySelector('.message.assistant:last-child')?.textContent).toContain('收到你的问题'));
}
beforeEach(() => {
  localStorage.clear(); request.mockReset();
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  request.mockImplementation(async (_url, init) => new Response(JSON.stringify(init?.method === 'POST' ? { reply: '收到你的问题', mode: 'ai' } : { mode: 'ai', message: '使用推荐模型' }), { headers: { 'Content-Type': 'application/json' } }));
});
afterEach(() => { widgets.forEach(widget => widget.remove()); widgets = []; document.querySelectorAll('main').forEach(node => node.remove()); window.getSelection()?.removeAllRanges(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe('Dafeiyu host integration', () => {
  it('uses local animations for interactions without sending chat requests', () => {
    const widget = mount(); widget.open();
    click(widget, '[data-pet-action="eat"]');
    expect(widget.shadowRoot!.querySelector<HTMLVideoElement>('video')!.src).toContain('/pet/eat.webm');
    click(widget, '[data-pet-action="whale"]');
    expect(widget.shadowRoot!.querySelector<HTMLVideoElement>('video')!.src).toContain('/pet/whale.webm');
    expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });
  it('keeps quick questions available while image generation is active', async () => {
    const widget = mount(); widget.setGenerationState(true); widget.open();
    expect(widget.shadowRoot!.querySelector<HTMLVideoElement>('video')!.src).toContain('/pet/thinking.webm');
    expect(widget.shadowRoot!.querySelector<HTMLTextAreaElement>('textarea')!.disabled).toBe(false);
    await send(widget, '生图时问个问题');
    expect(widget.shadowRoot!.querySelector<HTMLVideoElement>('video')!.src).toContain('/pet/thinking.webm');
    widget.setGenerationState(false, true);
    expect(widget.shadowRoot!.querySelector('.pet-bubble')!.textContent).toContain('图片结果更新');
    expect(widget.shadowRoot!.querySelectorAll('.pet-bubble-actions button')).toHaveLength(2);
  });
  it('asks about the day weather once, then waits forty-five minutes and may omit choices', async () => {
    request.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/api/companion/care')) return new Response(JSON.stringify({ nudges: [
        { kind: 'weather', text: '两江现在小雨，18°C，出门记得带伞。', choices: [{ label: '看看天气', choice: 'care-weather', prompt: '聊聊两江天气' }, { label: '先忙着', choice: 'later' }] },
        { kind: 'note', text: '两江有条新鲜事：城市形象宣传语进入评审', choices: [{ label: '聊聊这个', choice: 'care-note' }, { label: '先不用', choice: 'later' }] },
      ] }), { headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify(init?.method === 'POST' ? { reply: '收到你的问题', mode: 'ai' } : { mode: 'ai', message: '使用推荐模型' }), { headers: { 'Content-Type': 'application/json' } });
    });
    vi.spyOn(Math, 'random').mockReturnValue(0.8);
    // The care bookkeeping buckets by Beijing date, so pin the clock mid-morning;
    // inheriting the wall clock made this test fail when run near midnight.
    vi.useFakeTimers({ now: new Date('2026-10-27T02:00:00.000Z') });
    const widget = mount();
    await vi.advanceTimersByTimeAsync(1200);
    expect(widget.shadowRoot!.querySelector('.pet-bubble-text')!.textContent).toContain('带伞');
    expect(widget.shadowRoot!.querySelectorAll('.pet-bubble-actions button')).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(15000);
    expect(widget.shadowRoot!.querySelector('.pet-bubble')!.classList.contains('visible')).toBe(false);
    await vi.advanceTimersByTimeAsync(45 * 60 * 1000);
    expect(widget.shadowRoot!.querySelector('.pet-bubble-text')!.textContent).not.toContain('带伞');
    vi.useRealTimers();
  });
  it('plays an action for a local bubble choice and opens chat only for a chat choice', async () => {
    const widget = mount();
    widget.say('要不要互动？', [{ label: '歇一会儿', choice: 'rest' }, { label: '接着聊', choice: 'care-weather', prompt: '聊聊两江天气' }]);
    click(widget, '[data-bubble-choice="rest"]');
    expect(widget.shadowRoot!.querySelector('.panel')!.hasAttribute('hidden')).toBe(true);
    expect(widget.shadowRoot!.querySelector<HTMLVideoElement>('video')!.src).toContain('/pet/sleep.webm');
    expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
    widget.say('要不要接着聊？', [{ label: '聊聊天气', choice: 'care-weather', prompt: '聊聊两江天气' }]);
    click(widget, '[data-bubble-choice="care-weather"]');
    expect(widget.shadowRoot!.querySelector('.panel')!.hasAttribute('hidden')).toBe(false);
    await vi.waitFor(() => expect(request.mock.calls.some(([, init]) => init?.method === 'POST' && String(init.body).includes('聊聊两江天气'))).toBe(true));
  });
  it('locks the site endpoint despite a saved external address or settings edits', async () => {
    localStorage.setItem('fish-test:one', JSON.stringify({ endpoint: 'https://other.test/api/chat' }));
    const widget = mount(); widget.open(); click(widget, '[data-do="settings"]');
    expect(widget.shadowRoot!.querySelector<HTMLElement>('.endpoint-field')!.hidden).toBe(true);
    widget.shadowRoot!.querySelector<HTMLInputElement>('[name="endpoint"]')!.value = 'https://other.test/api/chat';
    widget.shadowRoot!.querySelector('form.settings-view')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await send(widget, 'hello');
    expect(request.mock.calls.find(([, init]) => init?.method === 'POST')?.[0]).toBe('/api/companion/chat');
  });
  it('adds page text only on request and excludes form/private content', async () => {
    const main = document.createElement('main'); main.setAttribute('data-assistant-context', '');
    main.innerHTML = '<p>公开出图说明</p><form><textarea>表单秘密</textarea></form><p data-private>私密信息</p>';
    document.body.append(main);
    const widget = mount(); widget.open();
    await send(widget, 'first');
    expect(JSON.parse(request.mock.calls.find(([, init]) => init?.method === 'POST')![1].body)).not.toHaveProperty('context');
    click(widget, '[data-do="context"]');
    await send(widget, 'second');
    const calls = request.mock.calls.filter(([, init]) => init?.method === 'POST');
    const context = JSON.parse(calls[1][1].body).context;
    expect(context.content).toContain('公开出图说明');
    expect(context.content).not.toMatch(/表单秘密|私密信息/);
  });
  it('rejects selected private content, including a range that crosses a private region', () => {
    const main = document.createElement('main'); main.setAttribute('data-assistant-context', ''); main.innerHTML = '<p>公开文字</p><p data-private>账号秘密</p>'; document.body.append(main);
    const widget = mount(); widget.open();
    const range = document.createRange(); range.selectNodeContents(main); window.getSelection()!.addRange(range);
    click(widget, '[data-do="context"]');
    expect(widget.shadowRoot!.querySelector('.error')!.textContent).toContain('私密区域');
    expect(widget.shadowRoot!.querySelector<HTMLElement>('.context-chip')!.hidden).toBe(true);
  });
  it('separates histories by storage key and keeps hidden pets paused', async () => {
    const first = mount('fish-test:owner-a'); first.open(); await send(first, 'owner-a-message'); first.remove();
    const second = mount('fish-test:owner-b');
    expect(second.shadowRoot!.querySelector('.messages')!.textContent).not.toContain('owner-a-message');
    second.setVisible(false); expect(second.style.display).toBe('none');
    second.setVisible(true); expect(second.style.display).toBe('');
    const restored = mount('fish-test:owner-a'); expect(restored.shadowRoot!.querySelector('.messages')!.textContent).toContain('owner-a-message');
  });
  it('aborts the current reply when the host removes the widget', async () => {
    let signal: AbortSignal | undefined;
    request.mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return new Response('{}', { headers: { 'Content-Type': 'application/json' } });
      signal = init.signal;
      return new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
    });
    const widget = mount(); widget.open();
    widget.shadowRoot!.querySelector<HTMLTextAreaElement>('textarea')!.value = 'wait';
    widget.shadowRoot!.querySelector('form.composer')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(signal).toBeDefined()); widget.remove(); expect(signal!.aborted).toBe(true);
  });
});

describe('Dafeiyu attachments', () => {
  const file = { id: '11111111-1111-4111-8111-111111111111', name: '商品资料.txt', mimeType: 'text/plain', kind: 'document', size: 18, truncated: false };
  it('uploads, sends IDs only, restores attachment history and keeps attachments when retrying', async () => {
    let fail = true;
    request.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/api/chat-attachments')) return new Response(JSON.stringify(file), { status: 201 });
      if (init?.method === 'POST') { if (fail) return new Response(JSON.stringify({ error: '暂时不可用' }), { status: 503 }); return new Response(JSON.stringify({ reply: '收到你的问题', mode: 'ai' }), { headers: { 'Content-Type': 'application/json' } }); }
      return new Response(JSON.stringify({ mode: 'ai' }), { headers: { 'Content-Type': 'application/json' } });
    });
    const widget = mount('fish-files'); widget.open();
    const input = widget.shadowRoot!.querySelector<HTMLInputElement>('.attachment-input')!;
    Object.defineProperty(input, 'files', { value: [new File(['产品资料'], file.name, { type: file.mimeType })] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.waitFor(() => expect(widget.shadowRoot!.querySelector('.attachment-drafts')?.textContent).toContain('1 KB'));
    widget.shadowRoot!.querySelector<HTMLTextAreaElement>('textarea')!.value = '帮我看看附件';
    widget.shadowRoot!.querySelector('form.composer')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(widget.shadowRoot!.querySelector('.error')?.textContent).toContain('暂时不可用'));
    const payload = JSON.parse(request.mock.calls.find(([url]) => String(url).endsWith('/companion/chat'))![1].body);
    expect(payload.messages.at(-1)).toEqual({ role: 'user', content: '帮我看看附件', attachmentIds: [file.id] });
    fail = false; click(widget, '[data-do="retry"]');
    await vi.waitFor(() => expect(widget.shadowRoot!.querySelector('.message.assistant:last-child')?.textContent).toContain('收到你的问题'));
    const retry = JSON.parse(request.mock.calls.filter(([url]) => String(url).endsWith('/companion/chat')).at(-1)![1].body);
    expect(retry.messages.at(-1).attachmentIds).toEqual([file.id]);
    expect(retry.messages.filter((message: { role: string }) => message.role === 'user')).toHaveLength(1);
    widget.remove(); const restored = mount('fish-files');
    expect(restored.shadowRoot!.querySelector('.attachment-row')?.textContent).toContain(file.name);
    expect(localStorage.getItem('fish-files')).not.toContain('base64');
  });
});
