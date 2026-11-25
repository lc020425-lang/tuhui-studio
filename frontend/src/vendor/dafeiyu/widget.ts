import styles from './widget.css?inline';
import {
  AttachmentQueue,
  CHAT_ATTACHMENT_ACCEPT,
  CHAT_ATTACHMENT_HELP,
  attachmentSize,
  type ChatAttachment,
} from '../../services/chatAttachments';
import { CompanionAttachmentViews, restoredAttachments } from './attachments';
import {
  CHARACTERS,
  CHARACTER_ORDER,
  isCharacterId,
  type Action,
  type CharacterId,
  type CharacterProfile,
} from './characters';
import { icon } from './icons';
import { PetPlayer } from './pet';
import { streamAnswer, type ChatMessage, type PageContext, type Mode } from './stream';

export type { CharacterId };

export type AssistantOptions = {
  endpoint: string;
  assetsBase: string;
  storageKey: string;
  size: 'small' | 'normal' | 'large';
  motion: boolean;
  roam?: boolean;
  gravity?: boolean;
  characterId?: CharacterId;
  fetcher?: typeof fetch;
  configEndpoint?: string;
  lockedEndpoint?: boolean;
  bottomInset?: number;
  displayName?: string;
};

const sizes = { small: 112, normal: 152, large: 192 };
const MAX_NAME_LENGTH = 20;
const VALID_ACTIONS = new Set<string>([
  'idle',
  'walk',
  'run',
  'stroll',
  'wave',
  'happy',
  'drag',
  'drop',
  'thinking',
  'sleep',
  'eat',
  'whale',
  'special',
  'sprint',
  'swan',
  'strut',
  'groove',
]);

const cleanName = (value: unknown) =>
  typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    : '';

const normalizeName = (value: unknown, fallback = CHARACTERS.deepseek.defaultName) =>
  Array.from(cleanName(value)).slice(0, MAX_NAME_LENGTH).join('') || fallback;

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), Math.max(min, max));

export class DafeiyuAssistant extends HTMLElement {
  private options: AssistantOptions = {
    endpoint: '/api/chat',
    assetsBase: '/pet/',
    storageKey: 'dafeiyu:v1',
    size: 'normal',
    characterId: 'deepseek',
    displayName: CHARACTERS.deepseek.defaultName,
    motion: !matchMedia('(prefers-reduced-motion: reduce)').matches,
    roam: true,
    gravity: false,
  };
  private customNames: Partial<Record<CharacterId, string>> = {};
  private messages: ChatMessage[] = [];
  private attachmentQueue?: AttachmentQueue;
  private attachmentViews?: CompanionAttachmentViews;
  private retryAttachments: ChatAttachment[] = [];
  private mode: Mode = 'unknown';
  private position: { x: number; y: number } | null = null;
  private customPosition = false;
  private ceilingDocked = false;
  private events = new AbortController();
  private request?: AbortController;
  private player?: PetPlayer;
  private pageContext?: PageContext;
  private opened = false;
  private busy = false;
  private dragging = false;
  private hovered = false;
  private suppressClick = false;
  private pokeCount = 0;
  private lastPokeAt = 0;
  private bubbleTimer?: ReturnType<typeof setTimeout>;
  private nudgeTimer?: ReturnType<typeof setTimeout>;
  private dockTimer?: ReturnType<typeof setTimeout>;
  private roamTimer?: ReturnType<typeof setTimeout>;
  private keyWalkTimer?: ReturnType<typeof setTimeout>;
  private roamStepCount = 0;
  private roamRaf = 0;
  private fallRaf = 0;
  private retryText = '';
  private built = false;
  private hostGenerating = false;
  private modeNote = '';
  private shadow = this.attachShadow({ mode: 'open' });

  private get profile(): CharacterProfile {
    return CHARACTERS[this.options.characterId || 'deepseek'] || CHARACTERS.deepseek;
  }

  configure(options: Partial<AssistantOptions>) {
    const previousAssets = this.options.assetsBase;
    const previousMotion = this.options.motion;
    const previousCharacter = this.options.characterId;
    this.options = { ...this.options, ...options };
    if (!isCharacterId(this.options.characterId)) this.options.characterId = 'deepseek';
    this.options.displayName = normalizeName(this.options.displayName, this.profile.defaultName);
    this.options.assetsBase = new URL(this.options.assetsBase, document.baseURI).href.replace(
      /\/?$/,
      '/',
    );
    if (this.built) {
      if (previousAssets !== this.options.assetsBase) this.player?.setBase(this.options.assetsBase);
      if (previousCharacter !== this.options.characterId) {
        this.player?.setCharacter(this.profile.id);
      }
      if (previousMotion !== this.options.motion) {
        this.player?.setMotion(this.options.motion);
        this.syncRoaming();
      }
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
    this.attachmentQueue = new AttachmentQueue(this.options.fetcher || fetch, () =>
      this.renderAttachmentDrafts(),
    );
    this.attachmentViews = new CompanionAttachmentViews(this.options.fetcher || fetch);
    this.built = true;
    this.player = new PetPlayer(
      this.$<HTMLVideoElement>('.pet-video'),
      this.$<HTMLImageElement>('.pet-poster'),
      this.$<HTMLCanvasElement>('.pet-canvas'),
      this.$<HTMLElement>('.pet-stage'),
      this.options.assetsBase,
      (activeAction) => this.syncActiveActionIndicator(activeAction),
    );
    this.player.setCharacter(this.profile.id);
    this.player.play('idle');
    this.player.setMotion(this.options.motion);
    this.updateIdentity();
    this.bind();
    this.renderMessages();
    this.place();
    this.detectMode();
    this.scheduleNudge(1200);
    this.syncRoaming();
  }

  disconnectedCallback() {
    this.events.abort();
    this.attachmentQueue?.dispose();
    this.attachmentViews?.clear();
    this.request?.abort();
    this.player?.pause();
    this.opened = false;
    this.stopRoamStep();
    this.stopFall();
    clearTimeout(this.roamTimer);
    clearTimeout(this.keyWalkTimer);
    clearTimeout(this.dockTimer);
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
      if (isCharacterId(data.characterId)) this.options.characterId = data.characterId;
      if (data.customNames && typeof data.customNames === 'object') {
        for (const id of CHARACTER_ORDER) {
          const val = cleanName(data.customNames[id]);
          if (val) this.customNames[id] = Array.from(val).slice(0, MAX_NAME_LENGTH).join('');
        }
      }
      const activeId = this.profile.id;
      if (typeof data.displayName === 'string') {
        const cleaned = Array.from(cleanName(data.displayName)).slice(0, MAX_NAME_LENGTH).join('');
        if (cleaned) {
          this.options.displayName = cleaned;
          if (cleaned !== this.profile.defaultName && !this.customNames[activeId]) {
            this.customNames[activeId] = cleaned;
          }
        } else {
          this.options.displayName = this.customNames[activeId] || this.profile.defaultName;
        }
      } else {
        this.options.displayName = this.customNames[activeId] || this.profile.defaultName;
      }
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
          .slice(-30)
          .map((message: ChatMessage) => ({
            role: message.role,
            content: message.content,
            attachments: restoredAttachments(message.attachments),
          }));
      if (data.position && Number.isFinite(data.position.x) && Number.isFinite(data.position.y)) {
        this.position = data.position;
        this.customPosition = data.customPosition !== false;
        this.ceilingDocked = Boolean(data.ceilingDocked && this.profile.upsideDown);
      }
      if (['small', 'normal', 'large'].includes(data.size)) this.options.size = data.size;
      if (
        typeof data.motion === 'boolean' &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches
      )
        this.options.motion = data.motion;
      if (typeof data.roam === 'boolean') this.options.roam = data.roam;
      if (typeof data.gravity === 'boolean') this.options.gravity = data.gravity;
      if (
        !this.options.lockedEndpoint &&
        typeof data.endpoint === 'string' &&
        this.validEndpoint(data.endpoint)
      )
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
          characterId: this.profile.id,
          customNames: this.customNames,
          messages: this.messages.filter((m) => m.content).slice(-30),
          position: this.position,
          customPosition: this.customPosition,
          ceilingDocked: this.ceilingDocked,
          size: this.options.size,
          displayName: this.options.displayName,
          motion: this.options.motion,
          roam: this.options.roam,
          gravity: this.options.gravity,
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

  private avatarUrlFor(id: CharacterId) {
    return new URL('../characters/' + id + '/avatar.webp?v=11', this.options.assetsBase).href;
  }

  private render() {
    this.shadow.innerHTML = `<style>${styles}</style>
      <div class="pet-area">
        <div class="pet-bubble" role="status"><p class="pet-bubble-text"></p><div class="pet-bubble-actions" hidden></div></div>
        <button class="pet-button" type="button" aria-label="打开大肥鱼聊天，可拖动" title="点击戳一戳 · 双击打开聊天 · 按住可拖动">
          <span class="pet-stage" data-media="video" data-gait="idle">
            <img class="pet-poster is-wide" alt=""/>
            <video class="pet-video" muted playsinline preload="metadata" aria-hidden="true"></video>
            <canvas class="pet-canvas" width="256" height="256" hidden aria-hidden="true"></canvas>
          </span>
        </button>
        <div class="pet-dock" role="toolbar" aria-label="桌宠快捷互动">
          <div class="pet-mini-actions">
            <button type="button" class="dock-btn" data-dock-slot="0" title="互动"></button>
            <button type="button" class="dock-btn" data-dock-slot="1" title="投喂"></button>
            <button type="button" class="dock-btn" data-dock-slot="2" title="动作" hidden></button>
            <button type="button" class="dock-btn" data-dock-slot="3" title="专属动作"></button>
            <button type="button" class="dock-btn" data-do="open-wardrobe" title="切换桌宠形象" aria-label="切换桌宠形象">${icon('wardrobe', 13)}</button>
          </div>
          <button class="pet-label" type="button" data-do="open">${icon('chat', 13)}<span>找我聊聊</span><i></i></button>
        </div>
      </div>
      <section class="panel" role="dialog" aria-label="大肥鱼聊天助手" tabindex="-1" hidden>
        <header class="panel-header">
          <button class="avatar-btn" type="button" data-do="wardrobe" title="切换桌宠形象" aria-label="切换桌宠形象"><img class="header-avatar" alt=""/></button>
          <div class="identity">
            <div class="identity-row">
              <button class="identity-name" type="button" data-do="rename" title="给我起个名字" aria-label="修改助手名字"><strong class="assistant-name"></strong>${icon('pencil', 12)}</button>
              <span class="character-tag"></span>
            </div>
            <span class="connection">正在连接…</span>
          </div>
          <div class="header-actions">
            <button class="icon-button" type="button" data-do="wardrobe" title="切换桌宠形象（12款）" aria-label="切换桌宠形象">${icon('wardrobe', 16)}</button>
            <button class="icon-button" type="button" data-do="new" title="新对话" aria-label="新对话">${icon('refresh', 16)}</button>
            <button class="icon-button" type="button" data-do="settings" title="助手设置" aria-label="打开助手设置">${icon('settings', 17)}</button>
            <button class="icon-button" type="button" data-do="close" title="收起面板 · 点击框外也可收起" aria-label="收起聊天">${icon('minus', 18)}</button>
          </div>
        </header>
        <div class="chat-view">
          <div class="pet-actions" role="group" aria-label="桌宠互动"></div>
          <div class="messages" role="log" aria-label="聊天记录" aria-live="off"></div>
          <div class="completion sr-only" role="status" aria-live="polite"></div>
          <div class="suggestions"></div>
          <div class="error" role="alert" hidden><span></span><button type="button" data-do="retry">重试</button></div>
          <div class="context-chip" hidden>${icon('book', 14)}<span></span><button type="button" data-do="detach" aria-label="移除页面内容">${icon('close', 14)}</button></div>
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
        <div class="wardrobe-view" hidden>
          <div class="wardrobe-top">
            <div class="wardrobe-title">
              <h2>桌宠图鉴 · 切换形象</h2>
              <p>点击即可换装，每位伙伴都有专属动作与性格</p>
            </div>
            <div class="wardrobe-toggles">
              <button type="button" class="pill-toggle" data-do="toggle-roam" aria-pressed="true" title="开启后桌宠会在屏幕内自主散步">${icon('walk', 12)}<span>散步</span></button>
              <button type="button" class="pill-toggle" data-do="toggle-gravity" aria-pressed="false" title="开启后拖拽松手会自动落回屏幕底边"><span>落底</span></button>
            </div>
          </div>
          <div class="character-grid" role="listbox" aria-label="可选桌宠形象"></div>
          <div class="wardrobe-footer">
            <span class="wardrobe-hint">提示：单击桌宠戳一戳，双击桌宠展开对话</span>
            <button type="button" class="back-chat" data-do="back">返回聊天</button>
          </div>
        </div>
        <form class="settings-view" hidden>
          <div class="settings-heading"><h2>你的桌宠伙伴</h2><p>起个专属昵称，调整桌宠尺寸与运动方式。</p></div>
          <label class="field name-field"><span>名字</span><input name="displayName" type="text" maxlength="40" placeholder="大肥鱼" autocomplete="off" aria-describedby="companion-name-help"/><small id="companion-name-help">最多 20 个字，留空恢复当前形象默认名字。</small></label>
          <label class="field">桌宠大小<select name="size"><option value="small">小一点</option><option value="normal">刚刚好</option><option value="large">大一点</option></select></label>
          <label class="switch-row"><span>角色动画<small>关闭后使用静态立绘</small></span><input name="motion" type="checkbox" role="switch"/></label>
          <label class="switch-row"><span>自由散步<small>空闲时在页面内自主走动与休息</small></span><input name="roam" type="checkbox" role="switch"/></label>
          <label class="switch-row"><span>松手落底<small>拖拽松开后自动落回底部安全区</small></span><input name="gravity" type="checkbox" role="switch"/></label>
          <label class="field endpoint-field">聊天代理地址<input name="endpoint" type="text" placeholder="/api/chat" spellcheck="false" required/><small>填写你自己的服务端地址。API 密钥留在服务器。</small></label>
          <p class="settings-error" role="alert" hidden></p>
          <div class="settings-actions"><button class="save-settings" type="submit">保存设置</button><button type="button" class="back-chat" data-do="back">返回聊天</button></div>
          <div class="settings-secondary"><button type="button" class="reset-position" data-do="reset">回到右下角</button><button type="button" class="back-chat" data-do="hide">暂时隐藏桌宠</button></div>
          <p class="privacy-note">对话与桌宠偏好保存在当前账号的浏览器里。只有你主动附上的页面文字和附件才会发送。</p>
        </form>
      </section>`;
    this.renderWardrobeCards();
    this.updateIdentity();
    if (this.options.lockedEndpoint) {
      this.$('.endpoint-field').hidden = true;
      this.$<HTMLInputElement>('[name="endpoint"]').disabled = true;
      this.$<HTMLInputElement>('[name="endpoint"]').required = false;
    }
  }

  private renderWardrobeCards() {
    const grid = this.$('.character-grid');
    grid.replaceChildren(
      ...CHARACTER_ORDER.map((id) => {
        const item = CHARACTERS[id];
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'character-card' + (id === this.profile.id ? ' is-selected' : '');
        card.dataset.character = id;
        card.setAttribute('role', 'option');
        card.setAttribute('aria-selected', String(id === this.profile.id));
        card.style.setProperty('--card-accent', item.accent);
        card.style.setProperty('--card-bg', item.cardBg);

        const banner = document.createElement('div');
        banner.className = 'card-banner';
        const blend = document.createElement('div');
        blend.className = 'card-blend';
        const word = document.createElement('strong');
        word.textContent = item.blendWord;
        const model = document.createElement('span');
        model.textContent = item.modelName;
        blend.append(word, model);

        const portrait = document.createElement('img');
        portrait.className = 'card-portrait';
        portrait.src = this.avatarUrlFor(id);
        portrait.alt = item.defaultName;
        portrait.loading = 'lazy';
        banner.append(blend, portrait);

        const meta = document.createElement('div');
        meta.className = 'card-meta';
        const nameRow = document.createElement('div');
        nameRow.className = 'card-name-row';
        const title = document.createElement('strong');
        title.textContent = this.customNames[id] || item.defaultName;
        const badge = document.createElement('span');
        badge.className = 'card-badge';
        badge.textContent = id === this.profile.id ? '当前' : item.styleLabel;
        nameRow.append(title, badge);

        const desc = document.createElement('span');
        desc.className = 'card-desc';
        desc.textContent = item.tagline;
        meta.append(nameRow, desc);

        card.append(banner, meta);
        return card;
      }),
    );
    this.syncWardrobeToggles();
  }

  private syncWardrobeToggles() {
    const roamBtn = this.shadow.querySelector<HTMLButtonElement>('[data-do="toggle-roam"]');
    const gravBtn = this.shadow.querySelector<HTMLButtonElement>('[data-do="toggle-gravity"]');
    if (roamBtn) roamBtn.setAttribute('aria-pressed', String(Boolean(this.options.roam)));
    if (gravBtn) gravBtn.setAttribute('aria-pressed', String(Boolean(this.options.gravity)));
  }

  private renderCharacterControls() {
    const c = this.profile;
    const actionsBar = this.$('.pet-actions');
    actionsBar.dataset.many = String(c.actions.length > 4);
    actionsBar.replaceChildren(
      ...c.actions.map((spec) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.petAction = spec.action;
        btn.title = spec.title;
        btn.innerHTML = icon(spec.icon, 13) + '<span></span>';
        btn.querySelector('span')!.textContent = spec.label;
        return btn;
      }),
    );

    const extraDockBtn = this.shadow.querySelector<HTMLButtonElement>('[data-dock-slot="2"]');
    if (extraDockBtn) extraDockBtn.hidden = c.actions.length <= 4;

    const dockSlots = c.actions.length > 4 ? [0, 1, 2, 3] : [0, 1, 3];
    const specIndices =
      c.actions.length > 4 ? [0, 1, 3, 4] : c.actions.length <= 3 ? [0, 1, 2] : [0, 1, 3];
    for (let i = 0; i < dockSlots.length; i++) {
      const dockBtn = this.shadow.querySelector<HTMLButtonElement>(`[data-dock-slot="${dockSlots[i]}"]`);
      const spec = c.actions[specIndices[i]];
      if (dockBtn && spec) {
        dockBtn.dataset.dockAction = spec.action;
        dockBtn.title = spec.label + ' · ' + spec.title;
        dockBtn.setAttribute('aria-label', spec.label);
        dockBtn.innerHTML = icon(spec.icon, 13);
      }
    }

    const suggestions = this.$('.suggestions');
    suggestions.replaceChildren(
      ...c.suggestions.map((item) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.dataset.prompt = item.prompt;
        btn.textContent = item.label;
        btn.insertAdjacentHTML('beforeend', icon('arrow', 12));
        return btn;
      }),
    );
    suggestions.hidden = this.messages.length > 0;
  }

  private updateIdentity() {
    const c = this.profile;
    const name = normalizeName(this.options.displayName, c.defaultName);
    this.style.setProperty('--pet-accent', c.accent);
    this.$('.assistant-name').textContent = name;
    this.$('.character-tag').textContent = c.blendWord + ' · ' + c.modelName;
    const headerAvatar = this.$<HTMLImageElement>('.header-avatar');
    headerAvatar.src = this.avatarUrlFor(c.id);
    headerAvatar.alt = name;
    this.$('.identity-name').title = '修改' + name + '的名字';
    this.$('.panel').setAttribute('aria-label', name + '聊天助手');
    this.$('.pet-button').setAttribute('aria-label', '打开' + name + '聊天，可拖动');
    this.$('.pet-label span').textContent =
      c.id === 'deepseek' && name === CHARACTERS.deepseek.defaultName ? '找我聊聊' : name;
    this.$('.pet-label').title = '和' + name + '聊聊';
    this.$('.composer-label').textContent = '给' + name + '发消息';
    this.$<HTMLInputElement>('[name="displayName"]').placeholder = c.defaultName;
    const bubbleText = this.$('.pet-bubble-text');
    if (!this.$('.pet-bubble').classList.contains('visible')) {
      bubbleText.textContent = c.idleBubble;
    }
    this.renderCharacterControls();
    this.renderWardrobeCards();
    this.shadow.querySelectorAll('.message.assistant .message-name').forEach((label) => {
      label.textContent = name;
    });
    const welcome = this.shadow.querySelector('[data-greeting]');
    if (welcome) welcome.textContent = c.greeting(name);
  }

  setCharacter(id: CharacterId) {
    if (!isCharacterId(id)) return;
    const previous = this.profile.id;
    this.options.characterId = id;
    if (!this.profile.upsideDown) this.ceilingDocked = false;
    this.options.displayName = this.customNames[id] || this.profile.defaultName;
    this.player?.setCharacter(id);
    this.updateIdentity();
    this.place();
    this.save();
    this.emit('settings', {
      displayName: this.options.displayName,
      characterId: id,
    });
    if (previous !== id) {
      this.pokeCount = 0;
      this.say(this.profile.lines.wave);
      this.flashDock();
    }
  }

  private flashDock(ms = 4200) {
    const area = this.$('.pet-area');
    area.classList.add('dock-visible');
    clearTimeout(this.dockTimer);
    this.dockTimer = setTimeout(() => area.classList.remove('dock-visible'), ms);
  }

  private pokePet() {
    const now = Date.now();
    this.pokeCount = now - this.lastPokeAt < 3500 ? this.pokeCount + 1 : 1;
    this.lastPokeAt = now;
    this.flashDock();
    if (this.pokeCount >= 4) {
      this.pokeCount = 0;
      const comboAction = this.profile.id === 'deepseek' ? 'whale' : 'special';
      this.player?.play(comboAction);
      this.say(this.profile.lines.pokeCombo, [
        { label: '换个形象', choice: 'wardrobe' },
        { label: '打开聊天', choice: 'open-chat' },
      ]);
      this.emit('action', { action: comboAction });
      return;
    }
    const action: Action = this.pokeCount % 2 === 1 ? 'happy' : 'wave';
    this.player?.play(action);
    const text = action === 'happy' ? this.profile.lines.happy : this.profile.lines.wave;
    const choices =
      this.pokeCount >= 2
        ? [
            { label: '投喂一下', choice: 'feed' },
            { label: '找我聊聊', choice: 'open-chat' },
          ]
        : [];
    this.say(text, choices);
    this.emit('action', { action });
  }

  private bind() {
    const signal = this.events.signal;
    this.bindAttachments(signal);
    document.addEventListener(
      'pointerdown',
      (event) => {
        if (this.opened && event.button === 0 && !event.composedPath().includes(this))
          this.close(false);
      },
      { capture: true, signal },
    );

    const area = this.$('.pet-area');
    area.addEventListener(
      'pointerenter',
      () => {
        this.hovered = true;
        if (this.roamRaf) this.stopRoamStep(true);
      },
      { signal },
    );
    area.addEventListener(
      'pointerleave',
      () => {
        this.hovered = false;
      },
      { signal },
    );

    this.shadow.addEventListener(
      'click',
      (event) => {
        const target = (event.target as Element).closest<HTMLButtonElement>('button');
        if (!target || target.classList.contains('pet-button')) return;

        const characterChoice = target.dataset.character;
        if (characterChoice && isCharacterId(characterChoice)) {
          this.setCharacter(characterChoice);
          return;
        }

        const bubbleChoice = target.dataset.bubbleChoice;
        if (bubbleChoice) {
          this.chooseBubble(bubbleChoice, target.dataset.bubblePrompt);
          return;
        }

        const action = target.dataset.petAction || target.dataset.dockAction;
        if (action && VALID_ACTIONS.has(action)) {
          this.stopRoamStep();
          this.play(action as Action);
          return;
        }

        if (target.dataset.prompt) {
          void this.send(target.dataset.prompt);
          return;
        }

        switch (target.dataset.do) {
          case 'open':
            this.open();
            break;
          case 'open-wardrobe':
            this.openWardrobe();
            break;
          case 'wardrobe':
            if (!this.$('.wardrobe-view').hidden) this.showChat();
            else this.showWardrobe();
            break;
          case 'toggle-roam':
            this.options.roam = !this.options.roam;
            this.syncWardrobeToggles();
            this.syncRoaming();
            this.save();
            this.say(this.options.roam ? '好耶，我可以在屏幕上自由散步啦～' : '收到，我乖乖待在原地陪你。');
            break;
          case 'toggle-gravity':
            this.options.gravity = !this.options.gravity;
            this.syncWardrobeToggles();
            if (this.options.gravity && !this.ceilingDocked) this.startFallToFloor();
            this.save();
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
          if (!this.$('.settings-view').hidden || !this.$('.wardrobe-view').hidden) {
            this.showChat();
            this.focusComposer();
          } else this.close();
        }
      },
      { signal },
    );
    window.addEventListener('resize', () => this.place(), { signal });
    window.visualViewport?.addEventListener('resize', () => this.place(), { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.hidden || this.style.display === 'none') {
          this.player?.pause();
          this.stopRoamStep();
        } else {
          this.player?.resume();
          this.syncRoaming();
        }
      },
      { signal },
    );

    const pet = this.$<HTMLButtonElement>('.pet-button');
    const stage = this.$<HTMLElement>('.pet-stage');
    let drag: {
      x: number;
      y: number;
      left: number;
      top: number;
      lastX: number;
      moved: boolean;
    } | null = null;

    pet.addEventListener(
      'pointerdown',
      (event) => {
        if (event.button !== 0) return;
        this.stopRoamStep();
        this.stopFall();
        const pos = this.position!;
        drag = {
          x: event.clientX,
          y: event.clientY,
          left: pos.x,
          top: pos.y,
          lastX: event.clientX,
          moved: false,
        };
        pet.setPointerCapture(event.pointerId);
      },
      { signal },
    );

    pet.addEventListener(
      'pointermove',
      (event) => {
        if (!drag) return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        const vx = event.clientX - drag.lastX;
        drag.lastX = event.clientX;
        if (Math.hypot(dx, dy) > 6 && !drag.moved) {
          drag.moved = true;
          this.dragging = true;
          this.ceilingDocked = false;
          this.player?.play('drag');
          pet.classList.add('dragging');
          this.say(this.profile.lines.drag);
        }
        if (drag.moved) {
          this.customPosition = true;
          this.player?.setDragVelocity(vx);
          const tilt = clamp(vx * 0.55, -14, 14);
          stage.style.setProperty('--drag-tilt', tilt.toFixed(1) + 'deg');
          this.position = { x: drag.left + dx, y: drag.top + dy };
          this.place();
        }
      },
      { signal },
    );

    const endDrag = () => {
      if (!drag) return;
      const wasMoved = drag.moved;
      drag = null;
      this.dragging = false;
      pet.classList.remove('dragging');
      stage.style.setProperty('--drag-tilt', '0deg');
      this.player?.setDragVelocity(0);
      if (wasMoved) {
        this.suppressClick = true;
        setTimeout(() => (this.suppressClick = false), 0);
        // Upside-down Claude snaps onto the ceiling if dragged near the top edge!
        if (this.profile.upsideDown && this.position && this.position.y <= 48) {
          this.ceilingDocked = true;
          this.position.y = 4;
          this.place();
          this.player?.play('drop');
          if (this.profile.lines.ceilingSnap) this.say(this.profile.lines.ceilingSnap);
        } else if (this.options.gravity) {
          this.startFallToFloor();
        } else {
          this.player?.play('drop');
          setTimeout(() => {
            if (!this.dragging && !this.busy && !this.hostGenerating) this.player?.play('idle');
          }, 560);
        }
        this.save();
        this.syncRoaming();
      }
    };

    pet.addEventListener('pointerup', endDrag, { signal });
    pet.addEventListener('pointercancel', endDrag, { signal });
    pet.addEventListener('lostpointercapture', endDrag, { signal });

    pet.addEventListener(
      'click',
      (event) => {
        if (this.suppressClick) return;
        // Keyboard activation (detail === 0) opens/toggles chat directly for screen-reader accessibility
        if (event.detail === 0) {
          this.play('wave');
          this.opened ? this.close() : this.open();
          return;
        }
        if (this.opened) {
          this.play('wave');
          this.close();
          return;
        }
        this.pokePet();
      },
      { signal },
    );

    pet.addEventListener(
      'dblclick',
      () => {
        if (this.suppressClick) return;
        this.open();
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
          this.stopRoamStep();
          this.ceilingDocked = false;
          this.customPosition = true;
          this.position = { x: this.position!.x + x, y: this.position!.y + y };
          if (x !== 0 && this.options.motion) {
            this.player?.setFacing(x > 0 ? 1 : -1);
            if (this.profile.walkGaitSpecs?.length) {
              this.player?.play('walk');
              clearTimeout(this.keyWalkTimer);
              this.keyWalkTimer = setTimeout(() => {
                if (!this.dragging && !this.roamRaf && !this.busy && !this.hostGenerating) {
                  this.player?.play('idle');
                }
              }, 480);
            }
          }
          this.place();
          this.save();
        }
      },
      { signal },
    );
  }

  private floorY() {
    const height = window.visualViewport?.height || window.innerHeight;
    const size = sizes[this.options.size];
    const petHeight = size + 28;
    const inset = this.options.bottomInset ?? 20;
    return clamp(height - petHeight - Math.max(8, inset), 8, height - petHeight - 8);
  }

  private startFallToFloor() {
    this.stopFall();
    if (!this.position) return;
    const targetY = this.floorY();
    if (this.position.y >= targetY - 2) {
      this.position.y = targetY;
      this.place();
      this.player?.play('drop');
      return;
    }
    let vy = 120;
    let last = performance.now();
    const step = (now: number) => {
      this.fallRaf = 0;
      if (!this.position || this.dragging) return;
      const dt = Math.min(0.04, Math.max(0.001, (now - last) / 1000));
      last = now;
      vy += 1500 * dt;
      this.position.y += vy * dt;
      const floor = this.floorY();
      if (this.position.y >= floor) {
        this.position.y = floor;
        this.place();
        this.save();
        this.player?.play('drop');
        this.say(this.profile.lines.drop);
        return;
      }
      this.place();
      this.fallRaf = window.requestAnimationFrame(step);
    };
    this.fallRaf = window.requestAnimationFrame(step);
  }

  private stopFall() {
    if (this.fallRaf) {
      window.cancelAnimationFrame(this.fallRaf);
      this.fallRaf = 0;
    }
  }

  private syncRoaming() {
    clearTimeout(this.roamTimer);
    if (
      !this.options.motion ||
      !this.options.roam ||
      this.opened ||
      this.busy ||
      this.hostGenerating ||
      this.style.display === 'none' ||
      document.hidden
    ) {
      this.stopRoamStep(true);
      return;
    }
    const hasWalkClips = Boolean(this.profile.walkGaitSpecs?.length);
    const nextDelay = hasWalkClips
      ? 5500 + Math.floor(Math.random() * 6500)
      : 9000 + Math.floor(Math.random() * 9000);
    this.roamTimer = setTimeout(() => this.beginRoamStep(), nextDelay);
  }

  private beginRoamStep() {
    if (this.roamRaf) return;
    if (
      !this.options.motion ||
      !this.options.roam ||
      this.opened ||
      this.busy ||
      this.hostGenerating ||
      this.dragging ||
      this.hovered ||
      this.style.display === 'none' ||
      document.hidden ||
      !this.position
    ) {
      this.syncRoaming();
      return;
    }
    const width = window.innerWidth;
    const size = sizes[this.options.size];
    const minX = 16;
    const maxX = Math.max(minX, width - size - 16);
    if (maxX - minX < 80) {
      this.syncRoaming();
      return;
    }

    const curX = this.position.x;
    // Prefer strolling away from cramped edges
    const goRight = curX < minX + 90 ? true : curX > maxX - 90 ? false : Math.random() < 0.5;
    const dist = 72 + Math.random() * 160;
    const targetX = clamp(curX + (goRight ? dist : -dist), minX, maxX);
    const distActual = Math.abs(targetX - curX);
    if (distActual < 24) {
      this.syncRoaming();
      return;
    }

    const dir: 1 | -1 = targetX >= curX ? 1 : -1;
    let gaitAction: Action = 'walk';
    let speed =
      this.profile.locomotion === 'zoomies'
        ? 78
        : this.profile.locomotion === 'march'
          ? 52
          : 42;
    const gaits = this.profile.walkGaitSpecs;
    if (gaits?.length) {
      const idx = this.roamStepCount++;
      const runSpec = gaits.find((g) => g.action === 'run');
      const nonRun = gaits.filter((g) => g.action !== 'run');
      const chosen =
        runSpec && (distActual >= (runSpec.minDist ?? 135) || idx % 3 === 2)
          ? runSpec
          : nonRun[idx % Math.max(1, nonRun.length)] || gaits[0];
      gaitAction = chosen.action;
      speed = chosen.speed;
    }
    this.player?.setFacing(dir);
    this.player?.play(gaitAction);
    let last = performance.now();

    const step = (now: number) => {
      this.roamRaf = 0;
      if (
        !this.position ||
        this.dragging ||
        this.hovered ||
        this.opened ||
        this.busy ||
        !this.options.motion ||
        !this.options.roam
      ) {
        this.player?.play('idle');
        this.syncRoaming();
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const nextX = this.position.x + dir * speed * dt;
      const reached = dir > 0 ? nextX >= targetX : nextX <= targetX;
      this.customPosition = true;
      this.position.x = reached ? targetX : nextX;
      this.place();
      if (reached) {
        this.player?.play('idle');
        this.save();
        this.syncRoaming();
        return;
      }
      this.roamRaf = window.requestAnimationFrame(step);
    };
    this.roamRaf = window.requestAnimationFrame(step);
  }

  private stopRoamStep(returnIdle = false) {
    clearTimeout(this.roamTimer);
    if (this.roamRaf) {
      window.cancelAnimationFrame(this.roamRaf);
      this.roamRaf = 0;
      if (returnIdle && !this.dragging && !this.busy && !this.hostGenerating) {
        this.player?.play('idle');
      }
    }
  }

  private place() {
    const width = window.innerWidth,
      height = window.visualViewport?.height || window.innerHeight;
    const size = sizes[this.options.size];
    const petHeight = size + 28;
    const inset = this.options.bottomInset ?? 20;
    if (!this.position || !this.customPosition) {
      this.position = { x: width - size - 26, y: height - petHeight - Math.max(8, inset) };
    }
    const minTop = this.ceilingDocked && this.profile.upsideDown ? 2 : 8;
    this.position = {
      x: clamp(this.position.x, 8, width - size - 8),
      y: clamp(this.position.y, minTop, height - petHeight - 8),
    };
    const area = this.$('.pet-area');
    area.classList.toggle('ceiling-docked', this.ceilingDocked && Boolean(this.profile.upsideDown));
    area.style.width = size + 'px';
    area.style.left = this.position.x + 'px';
    area.style.top = this.position.y + 'px';
    const panel = this.$('.panel');
    const keyboardOpen = height < window.innerHeight - 120;
    const panelInset = width <= 520 && !keyboardOpen ? Math.min(inset, 76) : 0;
    const panelHeight = Math.min(580, height - Math.max(32, panelInset + 24));
    panel.classList.toggle('compact', height < 480);
    panel.style.setProperty('--panel-height', panelHeight + 'px');
    if (width > 520) {
      panel.style.left = clamp(this.position.x + size - 392, 16, width - 408) + 'px';
      const preferredTop =
        this.position.y < height * 0.4
          ? this.position.y + petHeight + 8
          : this.position.y - panelHeight - 12;
      panel.style.top = clamp(preferredTop, 16, height - panelHeight - 16) + 'px';
    } else {
      panel.style.left = '12px';
      panel.style.top =
        Math.max(
          12,
          (window.visualViewport?.offsetTop || 0) + height - panelHeight - panelInset - 12,
        ) + 'px';
    }
    const bubble = this.$('.pet-bubble');
    const bubbleWidth = Math.min(224, width - 16);
    bubble.style.width = bubbleWidth + 'px';
    bubble.style.right = 'auto';
    if (this.opened && width > 520 && this.position.x > bubbleWidth + 24) {
      bubble.style.left = -(bubbleWidth + 10) + 'px';
      bubble.style.top = 'auto';
      bubble.style.bottom = '16px';
    } else {
      bubble.style.left = Math.max(8 - this.position.x, size - bubbleWidth) + 'px';
      const below = this.position.y < (bubble.getBoundingClientRect().height || 64) + 18;
      bubble.style.top = below ? size + 4 + 'px' : 'auto';
      bubble.style.bottom = below ? 'auto' : 'calc(100% - 8px)';
    }
    area.classList.toggle('covered', this.opened && width <= 520);
  }

  open() {
    this.stopRoamStep(true);
    this.opened = true;
    this.$('.panel').hidden = false;
    this.hideBubble();
    this.showChat();
    this.place();
    this.focusComposer();
    this.scrollMessages();
    this.syncRoaming();
    this.emit('open');
  }

  openWardrobe() {
    this.stopRoamStep(true);
    this.opened = true;
    this.$('.panel').hidden = false;
    this.hideBubble();
    this.showWardrobe();
    this.place();
    this.syncRoaming();
    this.emit('open');
  }

  close(restoreFocus = true) {
    if (!this.opened) return;
    this.opened = false;
    this.$('.panel').hidden = true;
    this.place();
    if (restoreFocus) this.$('.pet-button').focus({ preventScroll: true });
    this.syncRoaming();
    this.emit('close');
  }

  setVisible(visible: boolean) {
    this.style.display = visible ? '' : 'none';
    if (visible) {
      this.player?.resume();
      this.syncRoaming();
    } else {
      this.close(false);
      this.stopRoamStep();
      this.player?.pause();
    }
    this.emit('visibility', { visible });
  }

  setGenerationState(active: boolean, completed = false) {
    this.hostGenerating = active;
    if (this.busy || this.style.display === 'none') return;
    if (active) {
      this.stopRoamStep();
      this.player?.play('thinking');
    } else if (completed) {
      this.player?.play('happy');
      this.say(this.profile.lines.genDone, [
        { label: '看看结果', choice: 'done' },
        { label: '再来一张', choice: 'again' },
      ]);
      this.syncRoaming();
    } else {
      this.player?.play('idle');
      this.syncRoaming();
    }
  }

  get preferences() {
    return { ...this.options };
  }

  private syncActiveActionIndicator(action: Action) {
    for (const btn of this.shadow.querySelectorAll<HTMLButtonElement>('.pet-actions button')) {
      btn.classList.toggle('is-playing', btn.dataset.petAction === action);
    }
    if (this.profile.mediaKind === 'sprite') {
      const headerAvatar = this.shadow.querySelector<HTMLImageElement>('.header-avatar');
      if (!headerAvatar) return;
      const poseFile =
        action === 'happy'
          ? 'happy.webp'
          : action === 'eat'
            ? 'eat.webp'
            : action === 'sleep'
              ? 'sleep.webp'
              : action === 'special' || action === 'whale'
                ? 'special.webp'
                : 'avatar.webp';
      headerAvatar.src = new URL(
        '../characters/' + this.profile.id + '/' + poseFile + '?v=4',
        this.options.assetsBase,
      ).href;
    }
  }

  play(action: Action) {
    this.stopRoamStep();
    let startedDash = false;
    if (
      (action === 'sprint' || action === 'strut') &&
      !this.opened &&
      this.options.motion &&
      !this.dragging &&
      this.position
    ) {
      const width = window.innerWidth;
      const size = sizes[this.options.size];
      const minX = 16;
      const maxX = Math.max(minX, width - size - 16);
      if (maxX - minX >= 60) {
        const curX = this.position.x;
        const goRight = curX < minX + 120 ? true : curX > maxX - 120 ? false : Math.random() < 0.5;
        const travel = action === 'sprint' ? 240 : 160;
        const targetX = clamp(curX + (goRight ? travel : -travel), minX, maxX);
        const dir: 1 | -1 = targetX >= curX ? 1 : -1;
        const speed = action === 'sprint' ? 84 : 54;
        this.player?.setFacing(dir);
        let last = performance.now();
        startedDash = true;
        const dashStep = (now: number) => {
          this.roamRaf = 0;
          if (!this.position || this.dragging || this.opened || !this.options.motion) {
            this.syncRoaming();
            return;
          }
          const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
          last = now;
          const nextX = this.position.x + dir * speed * dt;
          const reached = dir > 0 ? nextX >= targetX : nextX <= targetX;
          this.customPosition = true;
          this.position.x = reached ? targetX : nextX;
          this.place();
          if (reached) {
            if (!this.dragging && !this.busy && !this.hostGenerating) {
              this.player?.play('idle');
            }
            this.save();
            this.syncRoaming();
            return;
          }
          this.roamRaf = window.requestAnimationFrame(dashStep);
        };
        this.roamRaf = window.requestAnimationFrame(dashStep);
      }
    }
    this.player?.play(action);
    if (!startedDash) this.syncRoaming();
    const l = this.profile.lines;
    const lines: Partial<Record<Action, string>> = {
      happy: l.happy,
      wave: l.wave,
      eat: l.eat,
      sleep: l.sleep,
      whale: l.special,
      special: l.special,
      sprint: l.sprint,
      swan: l.swan,
      strut: l.strut,
      groove: l.groove,
    };
    if (lines[action]) this.say(lines[action]!);
    this.emit('action', { action });
  }

  say(text: string, choices: Array<{ label: string; choice: string; prompt?: string }> = []) {
    const bubble = this.$('.pet-bubble');
    this.$('.pet-bubble-text').textContent = text;
    const actions = this.$('.pet-bubble-actions');
    actions.replaceChildren(
      ...choices.slice(0, 2).map((item) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.bubbleChoice = item.choice;
        if ('prompt' in item && item.prompt) button.dataset.bubblePrompt = item.prompt;
        button.textContent = item.label;
        return button;
      }),
    );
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
    if (!this.isConnected) return;
    this.nudgeTimer = setTimeout(() => void this.maybeNudge(), delay);
  }

  private careKey(kind: 'weather' | 'checkin') {
    const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
    return this.options.storageKey + ':care:' + kind + ':' + day;
  }

  private careSeen(kind: 'weather' | 'checkin') {
    try {
      return localStorage.getItem(this.careKey(kind)) === '1';
    } catch {
      return false;
    }
  }

  private markCare(kind: 'weather' | 'checkin') {
    try {
      localStorage.setItem(this.careKey(kind), '1');
    } catch {
      /* Storage can be blocked. */
    }
  }

  private async careNudges() {
    const response = await (this.options.fetcher || fetch)('/api/companion/care');
    if (!response.ok) return [];
    const body = (await response.json()) as {
      nudges?: Array<{
        kind?: string;
        text?: string;
        choices?: Array<{ label?: string; choice?: string; prompt?: string }>;
      }>;
    };
    return (body.nudges || []).flatMap((item) => {
      if (!item.text || !item.kind) return [];
      const choices = (item.choices || [])
        .flatMap((choice) =>
          choice.label && choice.choice
            ? [{ label: choice.label, choice: choice.choice, prompt: choice.prompt }]
            : [],
        )
        .slice(0, 2);
      return [{ kind: item.kind, text: item.text, choices }];
    });
  }

  private localThoughts() {
    return this.hostGenerating ? this.profile.lines.genThoughts : this.profile.lines.idleThoughts;
  }

  private async maybeNudge() {
    if (!this.isConnected) return;
    const idle =
      !this.opened &&
      !this.busy &&
      this.style.display !== 'none' &&
      !document.hidden &&
      !this.$('.pet-bubble').classList.contains('visible');
    if (idle) {
      const care = await this.careNudges().catch(() => []);
      if (!this.isConnected) return;
      const weather = care.find((item) => item.kind === 'weather');
      const notes = care.filter((item) => item.kind === 'note');
      const firstToday = !this.careSeen('weather');
      const roll = Math.random();
      const thoughts = this.localThoughts();
      const candidate =
        firstToday && weather
          ? weather
          : !firstToday && notes.length && roll < 0.55
            ? notes[Math.floor((roll * notes.length) / 0.55)]
            : { ...thoughts[Math.floor(Math.random() * thoughts.length)], kind: 'thought' };
      const choices =
        candidate.kind === 'weather' || roll < 0.5 ? candidate.choices.slice(0, 2) : [];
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
    if (choice === 'open-chat') {
      this.open();
      return;
    }
    if (choice === 'wardrobe') {
      this.openWardrobe();
      return;
    }
    const l = this.profile.lines;
    const replies: Record<string, { text: string; action?: Action; prompt?: string }> = {
      pat: { text: l.happy, action: 'happy' },
      later: { text: '好呀，我先在这儿。', action: 'idle' },
      feed: { text: l.eat, action: 'eat' },
      rest: { text: l.sleep, action: 'sleep' },
      wait: { text: '我不走，一起等。', action: 'thinking' },
      done: { text: '去工作区看看吧。', action: 'happy' },
      again: { text: '想再来一张的话，回工作区点生成。', action: 'wave' },
      chat: { text: '好，我们接着聊。', action: 'wave', prompt: prompt || '陪我轻松聊一句。' },
      idea: {
        text: '来，我帮你理一理。',
        action: 'thinking',
        prompt: prompt || '给我几个优化商品出图提示词的小建议',
      },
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
    this.syncRoaming();
    this.save();
  }

  resetPosition() {
    this.stopRoamStep();
    this.stopFall();
    this.position = null;
    this.customPosition = false;
    this.ceilingDocked = false;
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
      const response = await (this.options.fetcher || fetch)(
        this.options.configEndpoint || this.options.endpoint.replace(/chat\/?$/, 'config'),
        {
          signal: AbortSignal.any([this.events.signal, AbortSignal.timeout(4000)]),
        },
      );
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
        ? '桌宠陪伴 · 体验模式'
        : this.mode === 'ai'
          ? '桌宠陪伴 · AI 在线'
          : '桌宠陪伴 · 本地互动就绪';
    this.$('.mode-note').textContent =
      this.modeNote ||
      (this.mode === 'demo'
        ? '当前为本地体验，回复由内置规则生成。'
        : this.mode === 'ai'
          ? '已启用 AI。回复仅供参考，请核实重要信息。'
          : '使用管理员推荐的语言模型，稍后可重试连接。');
    this.emit('mode', { mode: this.mode });
  }

  private bindAttachments(signal: AbortSignal) {
    const input = this.$<HTMLInputElement>('.attachment-input');
    this.$('[data-do="attach"]').addEventListener('click', () => input.click(), { signal });
    input.addEventListener(
      'change',
      () => {
        if (input.files && !this.busy) this.attachmentQueue?.add(Array.from(input.files));
        input.value = '';
      },
      { signal },
    );
    const composer = this.$('form.composer');
    composer.addEventListener(
      'dragover',
      (event) => {
        if ((event as DragEvent).dataTransfer?.types.includes('Files')) event.preventDefault();
      },
      { signal },
    );
    composer.addEventListener(
      'drop',
      (event) => {
        const files = Array.from((event as DragEvent).dataTransfer?.files || []);
        if (files.length) {
          event.preventDefault();
          if (!this.busy) this.attachmentQueue?.add(files);
        }
      },
      { signal },
    );
    this.$('textarea').addEventListener(
      'paste',
      (event) => {
        const files = Array.from((event as ClipboardEvent).clipboardData?.files || []);
        if (files.length) {
          event.preventDefault();
          if (!this.busy) this.attachmentQueue?.add(files);
        }
      },
      { signal },
    );
  }

  private renderAttachmentDrafts() {
    const container = this.$('.attachment-drafts');
    if (!container || !this.attachmentQueue) return;
    const queue = this.attachmentQueue;
    container.replaceChildren();
    container.hidden = !queue.items.length && !queue.error;
    for (const item of queue.items) {
      const row = document.createElement('div');
      row.className = 'attachment-row';
      if (item.preview) {
        const image = document.createElement('img');
        image.className = 'attachment-draft-image';
        image.src = item.preview;
        image.alt = '';
        row.append(image);
      }
      const label = document.createElement('span');
      label.className = 'attachment-label';
      const name = document.createElement('strong');
      name.textContent = item.file.name;
      name.title = item.file.name;
      const detail = document.createElement('small');
      detail.textContent =
        item.error ||
        (item.status === 'ready'
          ? item.attachment?.truncated
            ? '已读取前 24000 字'
            : attachmentSize(item.file.size)
          : '上传并读取中…');
      detail.setAttribute('role', item.error ? 'alert' : 'status');
      label.append(name, detail);
      row.append(label);
      if (item.status === 'error') {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'icon-button';
        retry.innerHTML = icon('refresh', 14);
        retry.setAttribute('aria-label', '重试上传 ' + item.file.name);
        retry.onclick = () => queue.retry(item.key);
        row.append(retry);
      }
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon-button';
      remove.innerHTML = icon('close', 14);
      remove.setAttribute('aria-label', '移除附件 ' + item.file.name);
      remove.onclick = () => queue.remove(item.key);
      row.append(remove);
      container.append(row);
    }
    if (queue.error) {
      const error = document.createElement('small');
      error.textContent = queue.error;
      error.setAttribute('role', 'alert');
      container.append(error);
    }
    this.$<HTMLButtonElement>('.send-button').disabled = !this.busy && queue.blocked;
    this.$<HTMLButtonElement>('[data-do="attach"]').disabled =
      this.busy || queue.items.length >= 4;
  }

  private renderMessages() {
    const list = this.$('.messages');
    this.attachmentViews?.clear();
    list.replaceChildren();
    if (!this.messages.length) {
      const name = normalizeName(this.options.displayName, this.profile.defaultName);
      const welcome = this.appendMessage({
        role: 'assistant',
        content: this.profile.greeting(name),
      });
      welcome.setAttribute('data-greeting', '');
    } else for (const message of this.messages) this.appendMessage(message);
    this.$('.suggestions').hidden = this.messages.length > 0;
    this.scrollMessages();
  }

  private appendMessage(message: ChatMessage) {
    const wrapper = document.createElement('div');
    wrapper.className = 'message ' + message.role;
    const label = document.createElement('span');
    label.className = 'message-name';
    label.textContent =
      message.role === 'user'
        ? '你'
        : normalizeName(this.options.displayName, this.profile.defaultName);
    const content = document.createElement('div');
    content.className = 'message-content';
    content.textContent = message.content;
    wrapper.append(label, content);
    for (const attachment of message.attachments || []) {
      const row = this.attachmentViews?.render(attachment);
      if (row) wrapper.append(row);
    }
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
    for (const btn of this.shadow.querySelectorAll<HTMLButtonElement>(
      '[data-prompt], [data-do="context"], [data-do="new"], [data-do="attach"]',
    ))
      btn.disabled = value;
    this.renderAttachmentDrafts();
    if (this.style.display === 'none') this.player?.pause();
    else this.player?.play(value || this.hostGenerating ? 'thinking' : 'idle');
    this.syncRoaming();
  }

  private async send(text: string, retry = false) {
    const attachments = retry ? this.retryAttachments : this.attachmentQueue?.ready || [];
    text = text.trim() || (attachments.length ? '请查看我上传的附件' : '');
    if (!text || this.busy) return;
    if (!retry && this.attachmentQueue?.blocked) {
      this.showError('请等待附件上传完成，或移除失败的附件后发送');
      return;
    }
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
    this.messages.push({
      role: 'user',
      content: text,
      ...(attachments.length ? { attachments } : {}),
    });
    this.attachmentQueue?.consume(attachments.map((attachment) => attachment.id));
    this.retryAttachments = attachments;
    this.save();
    this.messages = this.messages.slice(-29);
    if (this.messages[0]?.role === 'assistant') this.messages.shift();
    this.renderMessages();
    const requestMessages = this.messages.slice(-20).map((m) => ({ ...m }));
    while (
      requestMessages.length > 1 &&
      requestMessages.reduce((total, item) => total + item.content.length, 0) > 12000
    )
      requestMessages.shift();
    if (requestMessages[0]?.role === 'assistant') requestMessages.shift();
    const reply: ChatMessage = { role: 'assistant', content: '' };
    this.messages.push(reply);
    const content = this.appendMessage(reply);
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
        {
          messages: requestMessages,
          context: this.pageContext,
          characterId: this.profile.id,
        },
        this.request.signal,
        (chunk) => {
          const list = this.$('.messages');
          const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 100;
          reply.content += chunk;
          content.textContent = reply.content;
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
      this.$('.completion').textContent =
        normalizeName(this.options.displayName, this.profile.defaultName) +
        '回复完毕。' +
        reply.content;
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
      if (
        this.opened &&
        this.$('.settings-view').hidden &&
        this.$('.wardrobe-view').hidden
      )
        this.focusComposer();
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
        const ancestor =
          range.commonAncestorContainer instanceof Element
            ? range.commonAncestorContainer
            : range.commonAncestorContainer.parentElement;
        if (
          ancestor?.closest(excluded) ||
          Array.from(document.querySelectorAll(excluded)).some((element) =>
            range.intersectsNode(element),
          )
        ) {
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

  private showWardrobe() {
    this.$('.chat-view').hidden = true;
    this.$('.settings-view').hidden = true;
    this.$('.wardrobe-view').hidden = false;
    this.shadow
      .querySelector<HTMLButtonElement>('.header-actions [data-do="wardrobe"]')
      ?.classList.add('is-active');
    this.renderWardrobeCards();
  }

  private showSettings() {
    this.$('.chat-view').hidden = true;
    this.$('.wardrobe-view').hidden = true;
    this.$('.settings-view').hidden = false;
    this.shadow
      .querySelector<HTMLButtonElement>('.header-actions [data-do="wardrobe"]')
      ?.classList.remove('is-active');
    this.$<HTMLInputElement>('[name="displayName"]').value = normalizeName(
      this.options.displayName,
      this.profile.defaultName,
    );
    this.$<HTMLInputElement>('[name="displayName"]').removeAttribute('aria-invalid');
    this.$('.settings-error').hidden = true;
    this.$<HTMLInputElement>('[name="endpoint"]').value = this.options.endpoint;
    this.$<HTMLSelectElement>('[name="size"]').value = this.options.size;
    this.$<HTMLInputElement>('[name="motion"]').checked = this.options.motion;
    this.$<HTMLInputElement>('[name="roam"]').checked = Boolean(this.options.roam);
    this.$<HTMLInputElement>('[name="gravity"]').checked = Boolean(this.options.gravity);
    const nameInput = this.$<HTMLInputElement>('[name="displayName"]');
    nameInput.focus({ preventScroll: true });
    nameInput.select();
  }

  private showChat() {
    this.$('.chat-view').hidden = false;
    this.$('.wardrobe-view').hidden = true;
    this.$('.settings-view').hidden = true;
    this.shadow
      .querySelector<HTMLButtonElement>('.header-actions [data-do="wardrobe"]')
      ?.classList.remove('is-active');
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
    const endpoint = this.options.lockedEndpoint
      ? this.options.endpoint
      : this.$<HTMLInputElement>('[name="endpoint"]').value.trim();
    if (!this.validEndpoint(endpoint)) {
      this.$('.settings-error').textContent = '请填写有效的 http(s) 地址或 /api/chat 路径。';
      this.$('.settings-error').hidden = false;
      return;
    }
    this.options.endpoint = endpoint;
    const activeId = this.profile.id;
    if (!name) {
      delete this.customNames[activeId];
      this.options.displayName = this.profile.defaultName;
    } else {
      const normalized = normalizeName(name, this.profile.defaultName);
      if (normalized === this.profile.defaultName) delete this.customNames[activeId];
      else this.customNames[activeId] = normalized;
      this.options.displayName = normalized;
    }
    this.options.roam = this.$<HTMLInputElement>('[name="roam"]').checked;
    this.options.gravity = this.$<HTMLInputElement>('[name="gravity"]').checked;
    this.updateIdentity();
    this.setSize(this.$<HTMLSelectElement>('[name="size"]').value as AssistantOptions['size']);
    this.setMotion(this.$<HTMLInputElement>('[name="motion"]').checked);
    if (this.options.gravity && !this.ceilingDocked) this.startFallToFloor();
    this.$('.settings-error').hidden = true;
    this.save();
    this.detectMode();
    this.showChat();
    this.focusComposer();
    this.emit('settings', {
      displayName: this.options.displayName,
      characterId: activeId,
    });
    this.say('设置记住啦。');
  }
}

if (!customElements.get('dafeiyu-assistant'))
  customElements.define('dafeiyu-assistant', DafeiyuAssistant);
