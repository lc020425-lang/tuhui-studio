import styles from './widget.css?inline';
import { AttachmentQueue, CHAT_ATTACHMENT_ACCEPT, CHAT_ATTACHMENT_HELP, attachmentSize, type ChatAttachment } from '../../services/chatAttachments';
import { CompanionAttachmentViews, restoredAttachments } from './attachments';
import { icon } from './icons';
import { PetPlayer, type Action } from './pet';
import { streamAnswer, type ChatMessage, type PageContext, type Mode } from './stream';
export type AssistantOptions = {
  endpoint: string;
  assetsBase: string;
  storageKey: string;
  size: 'small' | 'normal' | 'large';
  motion: boolean;
  fetcher?: typeof fetch;
  configEndpoint?: string;
  lockedEndpoint?: boolean;
  bottomInset?: number;
  displayName?: string;
};
const sizes = { small: 112, normal: 152, large: 192 };
const DEFAULT_NAME = '大肥鱼';
const MAX_NAME_LENGTH = 20;
const cleanName = (value: unknown) => typeof value === 'string'
  ? value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim()
  : '';
const normalizeName = (value: unknown) => Array.from(cleanName(value)).slice(0, MAX_NAME_LENGTH).join('') || DEFAULT_NAME;
const greeting = (name: string) => '你好呀，我是' + name + '。\n等图片生成时，可以问我出图思路、润色提示词，或者陪你歇一会儿。';
const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));
export class DafeiyuAssistant extends HTMLElement {
  private options: AssistantOptions = {
    endpoint: '/api/chat',
    assetsBase: '/pet/',
    storageKey: 'dafeiyu:v1',
    size: 'normal',
    displayName: DEFAULT_NAME,
    motion: !matchMedia('(prefers-reduced-motion: reduce)').matches,
  };
  private messages: ChatMessage[] = [];
  private attachmentQueue?: AttachmentQueue;
  private attachmentViews?: CompanionAttachmentViews;
  private retryAttachments: ChatAttachment[] = [];
  private mode: Mode = 'unknown';
  private position: { x: number; y: number } | null = null;
  private events = new AbortController();
  private request?: AbortController;
  private player?: PetPlayer;
  private pageContext?: PageContext;
  private opened = false;
  private busy = false;
  private suppressClick = false;
  private bubbleTimer?: ReturnType<typeof setTimeout>;
  private nudgeTimer?: ReturnType<typeof setTimeout>;
  private retryText = '';
  private built = false;
  private hostGenerating = false;
  private modeNote = '';
  private shadow = this.attachShadow({ mode: 'open' });
  configure(options: Partial<AssistantOptions>) {
    const previousAssets = this.options.assetsBase;
    const previousMotion = this.options.motion;
    this.options = { ...this.options, ...options };
    this.options.displayName = normalizeName(this.options.displayName);
    this.options.assetsBase = new URL(this.options.assetsBase, document.baseURI).href.replace(
      /\/?$/,
      '/',
    );
    if (this.built) {
      if (previousAssets !== this.options.assetsBase) this.player?.setBase(this.options.assetsBase);
      if (previousMotion !== this.options.motion) this.player?.setMotion(this.options.motion);
      this.updateIdentity();
      this.place();
    }
    return this;
  }
  connectedCallback() {
    this.events = new AbortController();
    this.configure({
      endpoint: this.getAttribute('endpoint') || this.options.endpoint,
      assetsBase: this.getAttribute('assets-base') || this.options.assetsBase,
    });
    this.restore();
    this.render();
    this.attachmentQueue = new AttachmentQueue(this.options.fetcher || fetch, () => this.renderAttachmentDrafts());
    this.attachmentViews = new CompanionAttachmentViews(this.options.fetcher || fetch);
    this.built = true;
    this.player = new PetPlayer(this.$<HTMLVideoElement>('.pet-video'), this.options.assetsBase);
    this.player.play('idle');
    this.player.setMotion(this.options.motion);
    this.$<HTMLImageElement>('.pet-poster').src = new URL(
      'poster.webp',
      this.options.assetsBase,
    ).href;
    this.bind();
    this.renderMessages();
    this.place();
    this.detectMode();
    this.scheduleNudge(1200);
  }
  disconnectedCallback() {
    this.events.abort();
    this.attachmentQueue?.dispose();
    this.attachmentViews?.clear();
    this.request?.abort();
    this.player?.pause();
    this.opened = false;
    clearTimeout(this.bubbleTimer);
    clearTimeout(this.nudgeTimer);
  }
  private $<T extends HTMLElement = HTMLElement>(selector: string) {
    return this.shadow.querySelector<T>(selector)!;
  }
  private restore() {
    try {
      const data = JSON.parse(localStorage.getItem(this.options.storageKey) || 'null');
      if (!data || typeof data !== 'object') return;
      this.options.displayName = normalizeName(data.displayName);
      if (Array.isArray(data.messages))
        this.messages = data.messages
          .filter(
            (m: ChatMessage) =>
              m &&
              ['user', 'assistant'].includes(m.role) &&
              typeof m.content === 'string' &&
              m.content.trim() &&
              m.content.length <= 4000,
          )
          .slice(-30).map((message: ChatMessage) => ({ role: message.role, content: message.content, attachments: restoredAttachments(message.attachments) }));
      if (data.position && Number.isFinite(data.position.x) && Number.isFinite(data.position.y))
        this.position = data.position;
      if (['small', 'normal', 'large'].includes(data.size)) this.options.size = data.size;
      if (
        typeof data.motion === 'boolean' &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
      )
        this.options.motion = data.motion;
      if (!this.options.lockedEndpoint && typeof data.endpoint === 'string' && this.validEndpoint(data.endpoint))
        this.options.endpoint = data.endpoint;
    } catch {
      /* Storage is optional in private and sandboxed browsers. */
    }
  }
  private save() {
    try {
      localStorage.setItem(
        this.options.storageKey,
        JSON.stringify({
          messages: this.messages.filter((m) => m.content).slice(-30),
          position: this.position,
          size: this.options.size,
          displayName: this.options.displayName,
          motion: this.options.motion,
          endpoint: this.options.endpoint,
        }),
      );
    } catch {
      /* Continue without persistence. */
    }
  }
  private validEndpoint(value: string) {
    if (!value) return false;
    try {
      const url = new URL(value, location.href);
      return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
    } catch {
      return false;
    }
  }
  private render() {
    this.shadow.innerHTML = `<style>${styles}</style>
      <div class="pet-area">
        <div class="pet-bubble" role="status"><p class="pet-bubble-text">我在这里，有事叫我呀。</p><div class="pet-bubble-actions" hidden></div></div>
        <button class="pet-button" aria-label="打开大肥鱼聊天，可拖动" title="点击聊天 · 拖动换个位置"><img class="pet-poster" alt=""/><video class="pet-video" muted playsinline preload="metadata" aria-hidden="true"></video></button>
        <button class="pet-label" data-do="open">${icon('chat', 14)}<span>找我聊聊</span><i></i></button>
      </div>
      <section class="panel" role="dialog" aria-label="大肥鱼聊天助手" tabindex="-1" hidden>
        <header class="panel-header">
          <span class="avatar">${icon('fish', 21)}</span>
          <div class="identity"><button class="identity-name" type="button" data-do="rename" title="给我起个名字" aria-label="修改助手名字"><strong class="assistant-name"></strong>${icon('pencil', 12)}</button><span class="connection">正在连接…</span></div>
          <div class="header-actions">
            <button class="icon-button" data-do="new" title="新对话" aria-label="新对话">${icon('refresh', 16)}</button>
            <button class="icon-button" data-do="settings" title="助手设置" aria-label="打开助手设置">${icon('settings', 17)}</button>
            <button class="icon-button" data-do="close" title="收起聊天 · 点击框外也可收起" aria-label="收起聊天">${icon('minus', 18)}</button>
          </div>
        </header>
        <div class="chat-view">
          <div class="pet-actions" role="group" aria-label="桌宠互动">
            <button type="button" data-pet-action="happy">${icon('heart', 13)}<span>摸摸</span></button>
            <button type="button" data-pet-action="eat">${icon('bowl', 13)}<span>投喂</span></button>
            <button type="button" data-pet-action="sleep">${icon('moon', 13)}<span>小憩</span></button>
            <button type="button" data-pet-action="whale">${icon('fish', 14)}<span>小鲸鱼</span></button>
          </div>
          <div class="messages" role="log" aria-label="聊天记录" aria-live="off"></div>
          <div class="completion sr-only" role="status" aria-live="polite"></div>
          <div class="suggestions"><button data-prompt="给我几个优化商品出图提示词的小建议">出图小建议${icon('arrow', 12)}</button><button data-prompt="工作有点累了，陪我休息一下吧">陪我歇一会儿${icon('arrow', 12)}</button></div>
          <div class="error" role="alert" hidden><span></span><button data-do="retry">重试</button></div>
          <div class="context-chip" hidden>${icon('book', 14)}<span></span><button data-do="detach" aria-label="移除页面内容">${icon('close', 14)}</button></div>
          <form class="composer">
            <div class="attachment-drafts" aria-label="待发送附件" hidden></div>
            <input class="attachment-input" type="file" multiple hidden accept="${CHAT_ATTACHMENT_ACCEPT}">
            <label class="sr-only composer-label" for="message-input">给大肥鱼发消息</label>
            <textarea id="message-input" name="message" rows="2" maxlength="4000" placeholder="聊聊你的想法…"></textarea>
            <div class="composer-bottom">
              <button class="icon-button" type="button" data-do="attach" aria-label="添加图片或附件" title="${CHAT_ATTACHMENT_HELP}">${icon('paperclip', 17)}</button>
              <button class="context-button" type="button" data-do="context" title="主动附上当前页面的公开文字">${icon('book', 14)}<span>读读这一页</span></button>
              <span class="typing" hidden>正在回复…</span>
              <button class="send-button" type="submit" aria-label="发送消息" title="发送消息">${icon('send', 17)}</button>
            </div>
          </form>
          <div class="mode-note" id="companion-mode-note" hidden>正在检查连接状态</div>
          <div class="panel-footnote"><span>粘贴 / 拖入附件 · 每个 8 MB</span><button type="button" data-do="model-info" aria-controls="companion-mode-note" aria-expanded="false" title="查看模型与连接信息">${icon('info', 12)}<span>模型信息</span></button></div>
        </div>
        <form class="settings-view" hidden>
          <div class="settings-heading"><h2>你的陪伴助手</h2><p>起个名字，调整到你喜欢的样子。</p></div>
          <label class="field name-field"><span>名字</span><input name="displayName" type="text" maxlength="40" placeholder="大肥鱼" autocomplete="off" aria-describedby="companion-name-help"/><small id="companion-name-help">最多 20 个字，留空恢复“大肥鱼”。称呼仅保存在当前账号的浏览器中。</small></label>
          <label class="field">角色大小<select name="size"><option value="small">小一点</option><option value="normal">刚刚好</option><option value="large">大一点</option></select></label>
          <label class="switch-row"><span>角色动画<small>关闭后使用静态形象</small></span><input name="motion" type="checkbox" role="switch"/></label>
          <label class="field endpoint-field">聊天代理地址<input name="endpoint" type="text" placeholder="/api/chat" spellcheck="false" required/><small>填写你自己的服务端地址。API 密钥留在服务器。</small></label>
          <p class="settings-error" role="alert" hidden></p>
          <div class="settings-actions"><button class="save-settings" type="submit">保存设置</button><button type="button" class="back-chat" data-do="back">返回聊天</button></div>
          <div class="settings-secondary"><button type="button" class="reset-position" data-do="reset">回到右下角</button><button type="button" class="back-chat" data-do="hide">暂时隐藏桌宠</button></div>
          <p class="privacy-note">对话保存在当前账号的浏览器里。只有你主动附上的页面文字和附件才会作为上下文发送。</p>
        </form>
      </section>`;
    this.updateIdentity();
    if (this.options.lockedEndpoint) {
      this.$('.endpoint-field').hidden = true;
      this.$<HTMLInputElement>('[name="endpoint"]').disabled = true;
      this.$<HTMLInputElement>('[name="endpoint"]').required = false;
    }
  }
  private updateIdentity() {
    const name = normalizeName(this.options.displayName);
    this.$('.assistant-name').textContent = name;
    this.$('.identity-name').title = '修改' + name + '的名字';
    this.$('.panel').setAttribute('aria-label', name + '聊天助手');
    this.$('.pet-button').setAttribute('aria-label', '打开' + name + '聊天，可拖动');
    this.$('.pet-label span').textContent = name === DEFAULT_NAME ? '找我聊聊' : name;
    this.$('.pet-label').title = '和' + name + '聊聊';
    this.$('.composer-label').textContent = '给' + name + '发消息';
    this.shadow.querySelectorAll('.message.assistant .message-name').forEach(label => { label.textContent = name; });
    const welcome = this.shadow.querySelector('[data-greeting]');
    if (welcome) welcome.textContent = greeting(name);
  }

  private bind() {
    const signal = this.events.signal;
    this.bindAttachments(signal);
    document.addEventListener('pointerdown', event => {
      // Shadow-root controls are retargeted to the host; composedPath keeps them inside.
      if (this.opened && event.button === 0 && !event.composedPath().includes(this)) this.close(false);
    }, { capture: true, signal });
    this.shadow.addEventListener(
      'click',
      (event) => {
        const target = (event.target as Element).closest<HTMLButtonElement>('button');
        if (!target) return;
        const bubbleChoice = target.dataset.bubbleChoice;
        if (bubbleChoice) { this.chooseBubble(bubbleChoice, target.dataset.bubblePrompt); return; }
        const action = target.dataset.petAction;
        if (action && ['happy', 'eat', 'sleep', 'whale'].includes(action)) { this.play(action as Action); return; }
        if (target.dataset.prompt) {
          void this.send(target.dataset.prompt);
          return;
        }
        switch (target.dataset.do) {
          case 'open':
            this.open();
            break;
          case 'close':
            this.close();
            break;
          case 'new':
            this.newConversation();
            break;
          case 'settings':
          case 'rename':
            this.showSettings();
            break;
          case 'model-info': {
            const note = this.$('.mode-note');
            note.hidden = !note.hidden;
            target.setAttribute('aria-expanded', String(!note.hidden));
            break;
          }
          case 'back':
            this.showChat();
            this.focusComposer();
            break;
          case 'context':
            this.attachPage();
            break;
          case 'detach':
            this.detachPage();
            break;
          case 'hide':
            this.setVisible(false);
            break;
          case 'reset':
            this.resetPosition();
            break;
          case 'retry':
            void this.send(this.retryText, true);
            break;
        }
      },
      { signal },
    );
    this.$<HTMLFormElement>('.composer').addEventListener(
      'submit',
      (event) => {
        event.preventDefault();
        if (this.busy) {
          this.request?.abort();
          return;
        }
        void this.send(this.$<HTMLTextAreaElement>('textarea').value);
      },
      { signal },
    );
    this.$<HTMLTextAreaElement>('textarea').addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          if (!this.busy) void this.send(this.$<HTMLTextAreaElement>('textarea').value);
        }
      },
      { signal },
    );
    this.$<HTMLFormElement>('.settings-view').addEventListener(
      'submit',
      (event) => {
        event.preventDefault();
        this.saveSettings();
      },
      { signal },
    );
    this.shadow.addEventListener(
      'keydown',
      (event) => {
        if ((event as KeyboardEvent).key === 'Escape') {
          (event as KeyboardEvent).stopPropagation();
          if (!this.$('.settings-view').hidden) { this.showChat(); this.focusComposer(); }
          else this.close();
        }
      },
      { signal },
    );
    window.addEventListener('resize', () => this.place(), { signal });
    window.visualViewport?.addEventListener('resize', () => this.place(), { signal });
    document.addEventListener(
      'visibilitychange',
      () => (document.hidden || this.style.display === 'none' ? this.player?.pause() : this.player?.resume()),
      { signal },
    );
    const pet = this.$<HTMLButtonElement>('.pet-button');
    let drag: { x: number; y: number; left: number; top: number; moved: boolean } | null = null;
    pet.addEventListener(
      'pointerdown',
      (event) => {
        if (event.button !== 0) return;
        const pos = this.position!;
        drag = { x: event.clientX, y: event.clientY, left: pos.x, top: pos.y, moved: false };
        pet.setPointerCapture(event.pointerId);
      },
      { signal },
    );
    pet.addEventListener(
      'pointermove',
      (event) => {
        if (!drag) return;
        const dx = event.clientX - drag.x,
          dy = event.clientY - drag.y;
        if (Math.hypot(dx, dy) > 6 && !drag.moved) {
          drag.moved = true;
          this.player?.play('drag');
          pet.classList.add('dragging');
          this.hideBubble();
        }
        if (drag.moved) {
          this.position = { x: drag.left + dx, y: drag.top + dy };
          this.place();
        }
      },
      { signal },
    );
    const endDrag = () => {
      if (!drag) return;
      if (drag.moved) {
        this.suppressClick = true;
        setTimeout(() => (this.suppressClick = false), 0);
        this.player?.play('idle');
        this.save();
      }
      pet.classList.remove('dragging');
      drag = null;
    };
    pet.addEventListener('pointerup', endDrag, { signal });
    pet.addEventListener('pointercancel', endDrag, { signal });
    pet.addEventListener('lostpointercapture', endDrag, { signal });
    pet.addEventListener(
      'click',
      () => {
        if (!this.suppressClick) {
          this.play('wave');
          this.opened ? this.close() : this.open();
        }
      },
      { signal },
    );
    pet.addEventListener(
      'keydown',
      (event) => {
        const keys: Record<string, [number, number]> = {
          ArrowLeft: [-20, 0],
          ArrowRight: [20, 0],
          ArrowUp: [0, -20],
          ArrowDown: [0, 20],
        };
        if (keys[event.key]) {
          event.preventDefault();
          const [x, y] = keys[event.key];
          this.position = { x: this.position!.x + x, y: this.position!.y + y };
          this.place();
          this.save();
        }
      },
      { signal },
    );
  }
  private place() {
    const width = window.innerWidth,
      height = window.visualViewport?.height || window.innerHeight;
    const size = sizes[this.options.size];
    const petHeight = size + 28;
    const inset = this.options.bottomInset ?? 20;
    if (!this.position) this.position = { x: width - size - 26, y: height - petHeight - inset };
    this.position = {
      x: clamp(this.position.x, 8, width - size - 8),
      y: clamp(this.position.y, 8, height - petHeight - Math.max(8, inset)),
    };
    const area = this.$('.pet-area');
    area.style.width = size + 'px';
    area.style.left = this.position.x + 'px';
    area.style.top = this.position.y + 'px';
    const panel = this.$('.panel');
    const keyboardOpen = height < window.innerHeight - 120;
    const panelInset = width <= 520 && !keyboardOpen ? Math.min(inset, 76) : 0;
    const panelHeight = Math.min(570, height - Math.max(32, panelInset + 24));
    panel.classList.toggle('compact', height < 480);
    panel.style.setProperty('--panel-height', panelHeight + 'px');
    if (width > 520) {
      panel.style.left = clamp(this.position.x + size - 384, 16, width - 400) + 'px';
      panel.style.top =
        clamp(this.position.y - panelHeight - 12, 16, height - panelHeight - 16) + 'px';
    } else {
      panel.style.left = '12px';
      panel.style.top =
        Math.max(12, (window.visualViewport?.offsetTop || 0) + height - panelHeight - panelInset - 12) + 'px';
    }
    const bubble = this.$('.pet-bubble');
    const bubbleWidth = Math.min(220, width - 16);
    bubble.style.width = bubbleWidth + 'px';
    bubble.style.right = 'auto';
    bubble.style.left = Math.max(8 - this.position.x, size - bubbleWidth) + 'px';
    const below = this.position.y < bubble.getBoundingClientRect().height + 16;
    bubble.style.top = below ? size + 'px' : 'auto';
    bubble.style.bottom = below ? 'auto' : 'calc(100% - 12px)';
    area.classList.toggle('covered', this.opened && width <= 520);
  }
  open() {
    this.opened = true;
    this.$('.panel').hidden = false;
    this.hideBubble();
    this.showChat();
    this.place();
    this.focusComposer();
    this.scrollMessages();
    this.emit('open');
  }
  close(restoreFocus = true) {
    if (!this.opened) return;
    this.opened = false;
    this.$('.panel').hidden = true;
    this.place();
    if (restoreFocus) this.$('.pet-button').focus({ preventScroll: true });
    this.emit('close');
  }
  setVisible(visible: boolean) {
    this.style.display = visible ? '' : 'none';
    if (visible) this.player?.resume();
    else {
      this.close(false);
      this.player?.pause();
    }
    this.emit('visibility', { visible });
  }
  setGenerationState(active: boolean, completed = false) {
    this.hostGenerating = active;
    if (this.busy || this.style.display === 'none') return;
    if (active) this.player?.play('thinking');
    else if (completed) { this.player?.play('happy'); this.say('图片结果更新啦，可以回工作区看看。', [{ label: '看看结果', choice: 'done' }, { label: '再来一张', choice: 'again' }]); }
    else this.player?.play('idle');
  }
  get preferences() {
    return { ...this.options };
  }
  play(action: Action) {
    this.player?.play(action);
    const lines: Partial<Record<Action, string>> = {
      happy: '摸摸头，今天也要开心呀。',
      wave: '嗨，我一直都在。',
      eat: '白米饭！开饭啦。',
      sleep: '小睡一会儿，有事叫我。',
      whale: '给你看我的小鲸鱼。',
    };
    if (lines[action]) this.say(lines[action]!);
    this.emit('action', { action });
  }
  say(text: string, choices: Array<{ label: string; choice: string; prompt?: string }> = []) {
    const bubble = this.$('.pet-bubble');
    this.$('.pet-bubble-text').textContent = text;
    const actions = this.$('.pet-bubble-actions');
    actions.replaceChildren(...choices.slice(0, 2).map(item => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.bubbleChoice = item.choice;
      if ('prompt' in item && item.prompt) button.dataset.bubblePrompt = item.prompt;
      button.textContent = item.label;
      return button;
    }));
    actions.hidden = choices.length === 0;
    bubble.classList.add('visible');
    clearTimeout(this.bubbleTimer);
    this.bubbleTimer = setTimeout(() => this.hideBubble(), 15000);
    this.place();
  }
  private hideBubble() {
    clearTimeout(this.bubbleTimer);
    this.$('.pet-bubble').classList.remove('visible');
  }
  private scheduleNudge(delay = 45 * 60 * 1000) {
    clearTimeout(this.nudgeTimer);
    this.nudgeTimer = setTimeout(() => void this.maybeNudge(), delay);
  }
  private careKey(kind: 'weather' | 'checkin') {
    const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
    return this.options.storageKey + ':care:' + kind + ':' + day;
  }
  private careSeen(kind: 'weather' | 'checkin') {
    try { return localStorage.getItem(this.careKey(kind)) === '1'; } catch { return false; }
  }
  private markCare(kind: 'weather' | 'checkin') {
    try { localStorage.setItem(this.careKey(kind), '1'); } catch { /* Storage can be blocked. */ }
  }
  private async careNudges() {
    const response = await (this.options.fetcher || fetch)('/api/companion/care');
    if (!response.ok) return [];
    const body = await response.json() as { nudges?: Array<{ kind?: string; text?: string; choices?: Array<{ label?: string; choice?: string; prompt?: string }> }> };
    return (body.nudges || []).flatMap(item => {
      if (!item.text || !item.kind) return [];
      const choices = (item.choices || []).flatMap(choice => choice.label && choice.choice ? [{ label: choice.label, choice: choice.choice, prompt: choice.prompt }] : []).slice(0, 2);
      return [{ kind: item.kind, text: item.text, choices }];
    });
  }
  private localThoughts() {
    return this.hostGenerating
      ? [{ text: '我在旁边看着，不打扰你。', choices: [] as Array<{ label: string; choice: string; prompt?: string }> }, { text: '这一张会出来的，我等你。', choices: [{ label: '陪我等等', choice: 'wait' }, { label: '聊聊进度', choice: 'idea', prompt: '我正在等图片生成，陪我说说现在可以做什么。' }] }]
      : [{ text: '做图做到这里，也算把今天照顾好了一点。', choices: [] }, { text: '要是累了，我就在这儿。', choices: [{ label: '歇一会儿', choice: 'rest' }, { label: '再聊一句', choice: 'chat', prompt: '陪我轻松聊一句，问问我现在在忙什么。' }] }];
  }
  private async maybeNudge() {
    const idle = !this.opened && !this.busy && this.style.display !== 'none' && !document.hidden && !this.$('.pet-bubble').classList.contains('visible');
    if (idle) {
      const care = await this.careNudges().catch(() => []);
      const weather = care.find(item => item.kind === 'weather');
      const notes = care.filter(item => item.kind === 'note');
      const firstToday = !this.careSeen('weather');
      const roll = Math.random();
      const candidate = firstToday && weather
        ? weather
        : !firstToday && notes.length && roll < 0.55
          ? notes[Math.floor(roll * notes.length / 0.55)]
          : { ...this.localThoughts()[Math.floor(Math.random() * this.localThoughts().length)], kind: 'thought' };
      const choices = candidate.kind === 'weather' || roll < 0.5 ? candidate.choices.slice(0, 2) : [];
      if (!this.opened && !this.busy && this.style.display !== 'none') {
        this.player?.play(roll < 0.35 ? 'wave' : 'idle');
        this.say(candidate.text, choices);
        if (firstToday) this.markCare('weather');
        else this.markCare('checkin');
      }
    }
    this.scheduleNudge();
  }
  private chooseBubble(choice: string, prompt?: string) {
    const replies: Record<string, { text: string; action?: Action; prompt?: string }> = {
      pat: { text: '嘿嘿，摸到啦。', action: 'happy' },
      later: { text: '好呀，我先在这儿。', action: 'idle' },
      feed: { text: '白米饭！谢谢你。', action: 'eat' },
      rest: { text: '那我眯一会儿。', action: 'sleep' },
      wait: { text: '我不走，一起等。', action: 'thinking' },
      done: { text: '去工作区看看吧。', action: 'happy' },
      again: { text: '想再来一张的话，回工作区点生成。', action: 'wave' },
      chat: { text: '好，我们接着聊。', action: 'wave', prompt: prompt || '陪我轻松聊一句。' },
      idea: { text: '来，我帮你理一理。', action: 'thinking', prompt: prompt || '给我几个优化商品出图提示词的小建议' },
      'care-weather': { text: '我按两江这边的天接着说。', action: 'wave', prompt },
      'care-note': { text: '好，我们就聊这一条。', action: 'happy', prompt },
    };
    const reply = replies[choice] || { text: '我在这里。', action: 'idle' as Action };
    const continueChat = Boolean(reply.prompt);
    if (reply.action) this.player?.play(reply.action);
    this.emit('choice', { choice, mode: continueChat ? 'chat' : 'action' });
    if (continueChat) {
      this.open();
      void this.send(reply.prompt!);
      return;
    }
    this.say(reply.text);
  }
  setSize(size: AssistantOptions['size']) {
    this.options.size = size;
    this.place();
    this.save();
    this.emit('settings', { size });
  }
  setMotion(enabled: boolean) {
    this.options.motion = enabled;
    this.player?.setMotion(enabled);
    this.save();
  }
  resetPosition() {
    this.position = null;
    this.place();
    this.save();
    this.say('好啦，我回到这里了。');
  }
  private emit(name: string, detail: Record<string, unknown> = {}) {
    this.dispatchEvent(
      new CustomEvent('dafeiyu:' + name, { detail, bubbles: true, composed: true }),
    );
  }
  private async detectMode() {
    if (!this.options.configEndpoint && !/\/api\/chat\/?$/.test(this.options.endpoint)) {
      this.mode = 'unknown';
      this.updateMode();
      return;
    }
    try {
      const response = await (this.options.fetcher || fetch)(this.options.configEndpoint || this.options.endpoint.replace(/chat\/?$/, 'config'), {
        signal: AbortSignal.any([this.events.signal, AbortSignal.timeout(4000)]),
      });
      if (response.ok) {
        const data = await response.json();
        this.mode = data.mode === 'demo' ? 'demo' : data.mode === 'ai' ? 'ai' : 'unknown';
        this.modeNote = typeof data.message === 'string' ? data.message : '';
      } else this.mode = 'unknown';
    } catch {
      this.mode = 'unknown';
    }
    this.updateMode();
  }
  private updateMode() {
    this.$('.connection').textContent =
      this.mode === 'demo'
        ? '在你身边 · 体验模式'
        : this.mode === 'ai'
          ? '在你身边 · AI 模式'
          : '在你身边 · 等待连接';
    this.$('.mode-note').textContent = this.modeNote || (
      this.mode === 'demo'
        ? '当前为本地体验，回复由内置规则生成。'
        : this.mode === 'ai'
          ? '已启用 AI。回复仅供参考，请核实重要信息。'
          : '使用管理员推荐的语言模型，稍后可重试连接。');
    this.emit('mode', { mode: this.mode });
  }
  private bindAttachments(signal: AbortSignal) {
    const input = this.$<HTMLInputElement>('.attachment-input');
    this.$('[data-do="attach"]').addEventListener('click', () => input.click(), { signal });
    input.addEventListener('change', () => { if (input.files && !this.busy) this.attachmentQueue?.add(Array.from(input.files)); input.value = ''; }, { signal });
    const composer = this.$('form.composer');
    composer.addEventListener('dragover', event => { if ((event as DragEvent).dataTransfer?.types.includes('Files')) event.preventDefault(); }, { signal });
    composer.addEventListener('drop', event => { const files = Array.from((event as DragEvent).dataTransfer?.files || []); if (files.length) { event.preventDefault(); if (!this.busy) this.attachmentQueue?.add(files); } }, { signal });
    this.$('textarea').addEventListener('paste', event => { const files = Array.from((event as ClipboardEvent).clipboardData?.files || []); if (files.length) { event.preventDefault(); if (!this.busy) this.attachmentQueue?.add(files); } }, { signal });
  }
  private renderAttachmentDrafts() {
    const container = this.$('.attachment-drafts');
    if (!container || !this.attachmentQueue) return;
    const queue = this.attachmentQueue;
    container.replaceChildren(); container.hidden = !queue.items.length && !queue.error;
    for (const item of queue.items) {
      const row = document.createElement('div'); row.className = 'attachment-row';
      if (item.preview) { const image = document.createElement('img'); image.className = 'attachment-draft-image'; image.src = item.preview; image.alt = ''; row.append(image); }
      const label = document.createElement('span'); label.className = 'attachment-label';
      const name = document.createElement('strong'); name.textContent = item.file.name; name.title = item.file.name;
      const detail = document.createElement('small'); detail.textContent = item.error || (item.status === 'ready' ? (item.attachment?.truncated ? '已读取前 24000 字' : attachmentSize(item.file.size)) : '上传并读取中…');
      detail.setAttribute('role', item.error ? 'alert' : 'status'); label.append(name, detail); row.append(label);
      if (item.status === 'error') { const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'icon-button'; retry.innerHTML = icon('refresh', 14); retry.setAttribute('aria-label', '重试上传 ' + item.file.name); retry.onclick = () => queue.retry(item.key); row.append(retry); }
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'icon-button'; remove.innerHTML = icon('close', 14); remove.setAttribute('aria-label', '移除附件 ' + item.file.name); remove.onclick = () => queue.remove(item.key); row.append(remove); container.append(row);
    }
    if (queue.error) { const error = document.createElement('small'); error.textContent = queue.error; error.setAttribute('role', 'alert'); container.append(error); }
    this.$<HTMLButtonElement>('.send-button').disabled = !this.busy && queue.blocked;
    this.$<HTMLButtonElement>('[data-do="attach"]').disabled = this.busy || queue.items.length >= 4;
  }
  private renderMessages() {
    const list = this.$('.messages');
    this.attachmentViews?.clear();
    list.replaceChildren();
    if (!this.messages.length) {
      const welcome = this.appendMessage({ role: 'assistant', content: greeting(normalizeName(this.options.displayName)) });
      welcome.setAttribute('data-greeting', '');
    }
    else for (const message of this.messages) this.appendMessage(message);
    this.$('.suggestions').hidden = this.messages.length > 0;
    this.scrollMessages();
  }
  private appendMessage(message: ChatMessage) {
    const wrapper = document.createElement('div');
    wrapper.className = 'message ' + message.role;
    const label = document.createElement('span');
    label.className = 'message-name';
    label.textContent = message.role === 'user' ? '你' : normalizeName(this.options.displayName);
    const content = document.createElement('div');
    content.className = 'message-content';
    content.textContent = message.content;
    wrapper.append(label, content);
    if (message.role === 'assistant') {
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'message-copy';
      copy.setAttribute('aria-label', '复制回复');
      copy.title = '复制这条回复';
      copy.innerHTML = icon('copy', 13) + '<span aria-live="polite">复制</span>';
      const status = copy.querySelector('span')!;
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(content.textContent || '');
          status.textContent = '已复制';
        } catch {
          status.textContent = '复制失败';
        }
        setTimeout(() => { status.textContent = '复制'; }, 2000);
      });
      wrapper.append(copy);
    }
    for (const attachment of message.attachments || []) { const row = this.attachmentViews?.render(attachment); if (row) wrapper.append(row); }
    this.$('.messages').append(wrapper);
    return content;
  }
  private scrollMessages() {
    const list = this.$('.messages');
    list.scrollTop = list.scrollHeight;
  }
  private setBusy(value: boolean) {
    this.busy = value;
    this.$<HTMLTextAreaElement>('textarea').disabled = value;
    this.$('.typing').hidden = !value;
    const button = this.$<HTMLButtonElement>('.send-button');
    button.innerHTML = icon(value ? 'stop' : 'send', 18);
    button.setAttribute('aria-label', value ? '停止回复' : '发送消息');
    button.title = value ? '停止回复' : '发送消息';
    this.$('.messages').setAttribute('aria-busy', String(value));
    for (const button of this.shadow.querySelectorAll<HTMLButtonElement>(
      '[data-prompt], [data-do="context"], [data-do="new"], [data-do="attach"]',
    ))
      button.disabled = value;
    this.renderAttachmentDrafts();
    if (this.style.display === 'none') this.player?.pause();
    else this.player?.play(value || this.hostGenerating ? 'thinking' : 'idle');
  }
  private async send(text: string, retry = false) {
    const attachments = retry ? this.retryAttachments : this.attachmentQueue?.ready || [];
    text = text.trim() || (attachments.length ? '请查看我上传的附件' : '');
    if (!text || this.busy) return;
    if (!retry && this.attachmentQueue?.blocked) { this.showError('请等待附件上传完成，或移除失败的附件后发送'); return; }
    if (text.length > 4000) {
      this.showError('消息最多 4000 字，请缩短后再发。');
      return;
    }
    this.showChat();
    this.$('.error').hidden = true;
    this.$('.suggestions').hidden = true;
    if (retry) {
      if (this.messages.at(-1)?.role === 'assistant') this.messages.pop();
      if (this.messages.at(-1)?.role === 'user') this.messages.pop();
    }
    this.messages.push({ role: 'user', content: text, ...(attachments.length ? { attachments } : {}) });
    this.attachmentQueue?.consume(attachments.map(attachment => attachment.id));
    this.retryAttachments = attachments;
    this.save();
    this.messages = this.messages.slice(-29);
    if (this.messages[0]?.role === 'assistant') this.messages.shift();
    this.renderMessages();
    const requestMessages = this.messages.slice(-20).map((m) => ({ ...m }));
    while (requestMessages.length > 1 && requestMessages.reduce((total, item) => total + item.content.length, 0) > 12000) requestMessages.shift();
    if (requestMessages[0]?.role === 'assistant') requestMessages.shift();
    const reply: ChatMessage = { role: 'assistant', content: '' };
    this.messages.push(reply);
    const content = this.appendMessage(reply);
    const replyText = document.createTextNode('');
    content.textContent = '让我想一想…';
    content.classList.add('pending');
    this.$<HTMLTextAreaElement>('textarea').value = '';
    this.setBusy(true);
    this.scrollMessages();
    this.request = new AbortController();
    this.retryText = text;
    const timeout = setTimeout(() => this.request?.abort('timeout'), 65000);
    try {
      await streamAnswer(
        this.options.endpoint,
        { messages: requestMessages, context: this.pageContext },
        this.request.signal,
        (chunk) => {
          const list = this.$('.messages');
          const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 100;
          if (!reply.content) content.replaceChildren(replyText);
          reply.content += chunk;
          replyText.appendData(chunk);
          content.classList.remove('pending');
          if (nearBottom) this.scrollMessages();
        },
        (mode) => {
          this.mode = mode;
          this.updateMode();
        },
        this.options.fetcher,
      );
      if (this.mode === 'unknown') {
        this.mode = 'ai';
        this.updateMode();
      }
      this.detachPage();
      this.$('.completion').textContent = normalizeName(this.options.displayName) + '回复完毕。' + reply.content;
    } catch (error) {
      const aborted = this.request.signal.aborted;
      const timeoutAborted = this.request.signal.reason === 'timeout';
      if (aborted && !timeoutAborted) {
        if (!reply.content) {
          this.messages.pop();
          content.closest('.message')?.remove();
        }
        this.showError('已停止回复。你可以重试或发送新消息。');
      } else {
        if (!reply.content) {
          this.messages.pop();
          content.closest('.message')?.remove();
        }
        this.showError(
          timeoutAborted
            ? '回复超时，请检查连接后重试。'
            : error instanceof Error && !(error instanceof TypeError)
              ? error.message
              : '没有连上聊天服务。请检查接口地址，或先启动本地服务。',
        );
      }
    } finally {
      clearTimeout(timeout);
      content.classList.remove('pending');
      this.setBusy(false);
      this.save();
      if (this.opened && this.$('.settings-view').hidden && !window.getSelection()?.toString()) this.focusComposer();
    }
  }
  private showError(text: string) {
    this.$('.error span').textContent = text;
    this.$('.error').hidden = false;
  }
  private newConversation() {
    if (this.busy) return;
    this.messages = [];
    this.retryText = '';
    this.retryAttachments = [];
    this.attachmentQueue?.clear();
    this.detachPage();
    this.renderMessages();
    this.$('.error').hidden = true;
    this.save();
    this.$<HTMLTextAreaElement>('textarea').focus();
  }
  private attachPage() {
    const selected = window.getSelection();
    const excluded = 'form,input,textarea,select,[data-private],[hidden],[aria-hidden="true"]';
    if (selected && !selected.isCollapsed) {
      for (let index = 0; index < selected.rangeCount; index += 1) {
        const range = selected.getRangeAt(index);
        const ancestor = range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
        if (ancestor?.closest(excluded) || Array.from(document.querySelectorAll(excluded)).some(element => range.intersectsNode(element))) {
          this.showError('选中的内容包含表单或私密区域，请只选择要讨论的正文。');
          return;
        }
      }
    }
    const selection = selected?.toString().trim();
    const source =
      document.querySelector('[data-assistant-context]') || document.querySelector('main,article');
    let text = selection || '';
    if (!text && source) {
      const copy = source.cloneNode(true) as HTMLElement;
      copy
        .querySelectorAll(
          'script,style,noscript,form,input,textarea,select,[hidden],[aria-hidden="true"],[data-private],dafeiyu-assistant',
        )
        .forEach((el) => el.remove());
      text = (copy.textContent || '').replace(/\s+/g, ' ').trim();
    }
    if (!text) {
      this.showError('这一页没有可读取的正文。先选中一段文字，再点「读读这一页」。');
      return;
    }
    this.pageContext = {
      title: document.title,
      url: location.origin + location.pathname,
      content: text.slice(0, 6000),
    };
    this.$('.context-chip span').textContent =
      (selection ? '选中的文字' : '当前页面') + ' · ' + this.pageContext.content.length + ' 字';
    this.$('.context-chip').hidden = false;
    this.$('.error').hidden = true;
    const input = this.$<HTMLTextAreaElement>('textarea');
    if (!input.value) input.value = '帮我总结一下这段内容。';
    input.focus();
  }
  private detachPage() {
    this.pageContext = undefined;
    this.$('.context-chip').hidden = true;
  }
  private showSettings() {
    this.$('.chat-view').hidden = true;
    this.$('.settings-view').hidden = false;
    this.$<HTMLInputElement>('[name="displayName"]').value = normalizeName(this.options.displayName);
    this.$<HTMLInputElement>('[name="displayName"]').removeAttribute('aria-invalid');
    this.$('.settings-error').hidden = true;
    this.$<HTMLInputElement>('[name="endpoint"]').value = this.options.endpoint;
    this.$<HTMLSelectElement>('[name="size"]').value = this.options.size;
    this.$<HTMLInputElement>('[name="motion"]').checked = this.options.motion;
    const nameInput = this.$<HTMLInputElement>('[name="displayName"]');
    nameInput.focus({ preventScroll: true });
    nameInput.select();
  }
  private showChat() {
    this.$('.chat-view').hidden = false;
    this.$('.settings-view').hidden = true;
  }
  private focusComposer() {
    const input = this.$<HTMLTextAreaElement>('textarea');
    (input.disabled ? this.$('.panel') : input).focus({ preventScroll: true });
  }
  private saveSettings() {
    const nameInput = this.$<HTMLInputElement>('[name="displayName"]');
    const name = cleanName(nameInput.value);
    if (Array.from(name).length > MAX_NAME_LENGTH) {
      this.$('.settings-error').textContent = '名字最多 20 个字，请缩短后保存。';
      this.$('.settings-error').hidden = false;
      nameInput.setAttribute('aria-invalid', 'true');
      nameInput.focus({ preventScroll: true });
      return;
    }
    nameInput.removeAttribute('aria-invalid');
    const endpoint = this.options.lockedEndpoint ? this.options.endpoint : this.$<HTMLInputElement>('[name="endpoint"]').value.trim();
    if (!this.validEndpoint(endpoint)) {
      this.$('.settings-error').textContent = '请填写有效的 http(s) 地址或 /api/chat 路径。';
      this.$('.settings-error').hidden = false;
      return;
    }
    this.options.endpoint = endpoint;
    this.options.displayName = normalizeName(name);
    this.updateIdentity();
    this.setSize(this.$<HTMLSelectElement>('[name="size"]').value as AssistantOptions['size']);
    this.setMotion(this.$<HTMLInputElement>('[name="motion"]').checked);
    this.$('.settings-error').hidden = true;
    this.save();
    this.detectMode();
    this.showChat();
    this.focusComposer();
    this.emit('settings', { displayName: this.options.displayName });
    this.say('设置记住啦。');
  }
}
if (!customElements.get('dafeiyu-assistant'))
  customElements.define('dafeiyu-assistant', DafeiyuAssistant);
