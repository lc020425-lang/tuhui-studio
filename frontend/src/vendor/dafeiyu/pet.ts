import { CHARACTERS, type Action, type CharacterId, type CharacterProfile } from './characters';

export type { Action };

type PoseKey =
  | 'idle'
  | 'happy'
  | 'eat'
  | 'sleep'
  | 'special'
  | 'sprint'
  | 'swan'
  | 'strut'
  | 'groove';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  life: number;
  maxLife: number;
  color: string;
  kind: 'star' | 'heart' | 'note' | 'spark';
  rot: number;
  vrot: number;
}

const ASSET_VER = 'v=11';
const LOOP_ACTIONS = new Set<Action>(['idle', 'walk', 'run', 'stroll', 'thinking', 'sleep', 'drag']);
const FROZEN_ACTION_DURATION: Partial<Record<Action, number>> = {
  wave: 2.2,
  happy: 3.8,
  eat: 4.2,
  whale: 4.5,
  special: 4.5,
  sprint: 4.5,
  swan: 5.5,
  strut: 3.5,
  groove: 3.5,
  drop: 0.6,
};

function poseKeyForAction(action: Action): PoseKey {
  switch (action) {
    case 'happy':
    case 'wave':
      return 'happy';
    case 'eat':
      return 'eat';
    case 'sleep':
      return 'sleep';
    case 'special':
    case 'whale':
      return 'special';
    case 'sprint':
    case 'run':
      return 'sprint';
    case 'swan':
      return 'swan';
    case 'strut':
      return 'strut';
    case 'groove':
    case 'stroll':
      return 'groove';
    default:
      return 'idle';
  }
}

function drawFourPointStar(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, rot = 0) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const rad = i % 2 === 0 ? r : r * 0.34;
    const ang = (i * Math.PI) / 4;
    const px = Math.cos(ang) * rad;
    const py = Math.sin(ang) * rad;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawHeart(ctx: CanvasRenderingContext2D, x: number, y: number, s: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s / 12, s / 12);
  ctx.beginPath();
  ctx.moveTo(0, 4);
  ctx.bezierCurveTo(-7, -3, -12, 2, 0, 11);
  ctx.bezierCurveTo(12, 2, 7, -3, 0, 4);
  ctx.fill();
  ctx.restore();
}

export class PetPlayer {
  private current: Action = 'idle';
  private frozen = false;
  private paused = false;
  private character: CharacterProfile = CHARACTERS.deepseek;
  private ctx: CanvasRenderingContext2D | null = null;
  private ctxChecked = false;
  private raf = 0;
  private actionTimer?: ReturnType<typeof setTimeout>;
  private lastTs = 0;
  private facing: 1 | -1 = 1;
  private particles: Particle[] = [];

  constructor(
    private video: HTMLVideoElement,
    private poster: HTMLImageElement,
    private canvas: HTMLCanvasElement,
    private stage: HTMLElement,
    private base: string,
    private onStateChange?: (action: Action) => void,
  ) {
    video.muted = true;
    video.playsInline = true;
    video.addEventListener('ended', () => {
      if (!LOOP_ACTIONS.has(this.current)) {
        this.play('idle');
      }
    });
    video.addEventListener('error', () => {
      video.classList.add('media-fallback');
    });
    this.syncCharacterMedia();
  }

  private getContext2D(): CanvasRenderingContext2D | null {
    if (this.ctxChecked) return this.ctx;
    this.ctxChecked = true;
    if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent || '')) {
      return null;
    }
    try {
      this.ctx = this.canvas.getContext('2d');
    } catch {
      this.ctx = null;
    }
    return this.ctx;
  }

  private charactersRoot() {
    return new URL('../characters/', this.base).href;
  }

  private isWideVideoCharacter(id: CharacterId = this.character.id) {
    return id === 'deepseek';
  }

  private poseUrl(id: CharacterId, pose: PoseKey) {
    const file = pose === 'idle' ? 'sprite.webp' : pose + '.webp';
    return new URL(id + '/' + file + '?' + ASSET_VER, this.charactersRoot()).href;
  }

  private posterUrl(id: CharacterId, action: Action = this.current) {
    if (this.isWideVideoCharacter(id)) {
      return new URL('poster.webp', this.base).href;
    }
    if (this.frozen) {
      return this.poseUrl(id, poseKeyForAction(action));
    }
    return new URL(id + '/poster.webp?' + ASSET_VER, this.charactersRoot()).href;
  }

  private videoUrl(id: CharacterId, action: Action) {
    if (this.isWideVideoCharacter(id)) {
      const file =
        action === 'walk' ||
        action === 'run' ||
        action === 'stroll' ||
        action === 'drop' ||
        action === 'sprint' ||
        action === 'swan' ||
        action === 'strut' ||
        action === 'groove'
          ? 'idle'
          : action === 'special'
            ? 'whale'
            : action;
      return new URL(file + '.webm', this.base).href;
    }
    const hasWalkClips = Boolean(CHARACTERS[id]?.walkGaitSpecs?.length);
    const file =
      action === 'drop'
        ? 'idle'
        : (action === 'walk' || action === 'run' || action === 'stroll') && !hasWalkClips
          ? 'idle'
          : action === 'whale'
            ? 'special'
            : action;
    return new URL(id + '/' + file + '.webm?' + ASSET_VER, this.charactersRoot()).href;
  }

  avatarUrl(id: CharacterId) {
    return new URL(id + '/avatar.webp?' + ASSET_VER, this.charactersRoot()).href;
  }

  setBase(base: string) {
    this.base = base;
    this.syncCharacterMedia();
    this.play('idle');
  }

  setCharacter(id: CharacterId) {
    const next = CHARACTERS[id] || CHARACTERS.deepseek;
    const changed = next.id !== this.character.id;
    this.character = next;
    this.clearParticles();
    this.syncCharacterMedia();
    if (changed) this.play('wave');
  }

  setFacing(dir: 1 | -1) {
    if (this.facing === dir) return;
    this.facing = dir;
    this.stage.style.setProperty('--pet-facing', String(dir));
  }

  setDragVelocity(vx: number) {
    const deg = Math.max(-14, Math.min(14, vx * 0.55));
    this.stage.style.setProperty('--drag-tilt', Math.abs(deg) < 0.2 ? '0deg' : `${deg.toFixed(1)}deg`);
  }

  private syncCharacterMedia() {
    const isWide = this.isWideVideoCharacter();
    this.stage.dataset.media = 'video';
    this.stage.dataset.character = this.character.id;
    this.stage.dataset.locomotion = this.character.locomotion;
    this.stage.classList.toggle('is-upside-down', Boolean(this.character.upsideDown));
    this.stage.classList.remove('canvas-ready');

    this.video.hidden = false;
    this.video.classList.toggle('is-wide', isWide);
    this.video.classList.toggle('is-square', !isWide);
    this.poster.className = isWide ? 'pet-poster is-wide' : 'pet-poster is-square';

    const pUrl = this.posterUrl(this.character.id, this.current);
    this.poster.src = pUrl;
    this.video.poster = pUrl;
    this.stage.style.setProperty('--pet-facing', String(this.facing));
  }

  setMotion(enabled: boolean) {
    this.frozen = !enabled;
    const pUrl = this.posterUrl(this.character.id, this.current);
    this.poster.src = pUrl;
    this.video.poster = pUrl;
    if (this.frozen) {
      this.video.pause();
      this.video.classList.add('media-fallback');
      this.stage.dataset.gait = 'idle';
      this.clearParticles();
    } else {
      this.video.classList.remove('media-fallback');
      if (!this.paused) this.video.play().catch(() => {});
    }
  }

  play(action: Action) {
    this.current = action;
    this.stage.dataset.gait = this.frozen ? 'idle' : action;
    clearTimeout(this.actionTimer);
    this.onStateChange?.(action);

    const pUrl = this.posterUrl(this.character.id, action);
    this.poster.src = pUrl;
    this.video.poster = pUrl;

    const nextSrc = this.videoUrl(this.character.id, action);
    this.video.loop = LOOP_ACTIONS.has(action);
    if (this.video.src !== nextSrc) {
      this.video.src = nextSrc;
    }

    if (this.frozen) {
      this.video.classList.add('media-fallback');
      this.video.load();
      const dur = FROZEN_ACTION_DURATION[action];
      if (dur) {
        this.actionTimer = setTimeout(() => {
          if (this.current === action) this.play('idle');
        }, dur * 1000);
      }
      return;
    }

    this.video.classList.remove('media-fallback');
    if (!this.paused) {
      this.video.play().catch(() => {});
    }

    if (action === 'drop') {
      this.actionTimer = setTimeout(() => {
        if (this.current === 'drop') this.play('idle');
      }, 550);
    }

    if (!this.isWideVideoCharacter() && !this.paused) {
      this.burstParticles(action);
    }
  }

  pause() {
    this.paused = true;
    clearTimeout(this.actionTimer);
    this.video.pause();
    this.clearParticles();
  }

  resume() {
    this.paused = false;
    if (!this.frozen) {
      this.video.play().catch(() => {});
    }
  }

  private clearParticles() {
    this.particles = [];
    if (this.raf) {
      window.cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    const ctx = this.ctx;
    if (ctx) ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.canvas.hidden = true;
  }

  private spawn(p: Partial<Particle> & Pick<Particle, 'x' | 'y' | 'kind' | 'color'>) {
    if (this.particles.length >= 28) this.particles.shift();
    this.particles.push({
      vx: 0,
      vy: -30,
      size: 9,
      life: 0,
      maxLife: 1.05,
      rot: 0,
      vrot: 0,
      ...p,
    });
  }

  private burstParticles(action: Action) {
    if (!this.getContext2D()) return;
    const c = this.character;
    const cx = 128;
    const cy = c.upsideDown && action !== 'special' ? 154 : 92;

    if (action === 'happy') {
      for (let i = 0; i < 6; i++) {
        const ang = -Math.PI * 0.88 + (i / 5) * Math.PI * 0.76;
        this.spawn({
          x: cx + Math.cos(ang) * 32,
          y: cy + Math.sin(ang) * 18,
          vx: Math.cos(ang) * 36,
          vy: -38 - Math.random() * 22,
          size: 8 + (i % 2) * 3,
          maxLife: 1.15,
          color: i % 2 === 0 ? c.accent : '#ff5d96',
          kind: c.vfx === 'music' ? 'note' : i % 2 === 0 ? 'star' : 'heart',
          vrot: (Math.random() - 0.5) * 3,
        });
      }
    } else if (action === 'special' || action === 'swan' || action === 'groove') {
      const useNote = action === 'swan' || c.vfx === 'music';
      for (let i = 0; i < 8; i++) {
        const ang = (i / 8) * Math.PI * 2;
        this.spawn({
          x: cx + Math.cos(ang) * 28,
          y: 120 + Math.sin(ang) * 24,
          vx: Math.cos(ang) * 44,
          vy: Math.sin(ang) * 36 - 18,
          size: 9,
          maxLife: 1.2,
          color: i % 2 === 0 ? c.accent : '#ffd35c',
          kind: useNote ? 'note' : 'star',
          vrot: 3.2,
        });
      }
    } else if (action === 'drop') {
      const footY = c.upsideDown ? 28 : 220;
      for (let i = -2; i <= 2; i++) {
        if (i === 0) continue;
        this.spawn({
          x: cx + i * 15,
          y: footY,
          vx: i * 30,
          vy: c.upsideDown ? 18 : -18,
          size: 6,
          maxLife: 0.55,
          color: c.accent,
          kind: 'spark',
        });
      }
    } else {
      return;
    }

    this.canvas.hidden = false;
    if (!this.raf) {
      this.lastTs = performance.now();
      const tick = (now: number) => {
        this.raf = 0;
        if (this.paused || this.frozen || this.particles.length === 0) {
          this.clearParticles();
          return;
        }
        const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000));
        this.lastTs = now;
        this.drawParticles(dt);
        if (this.particles.length > 0) {
          this.raf = window.requestAnimationFrame(tick);
        } else {
          this.clearParticles();
        }
      };
      this.raf = window.requestAnimationFrame(tick);
    }
  }

  private drawParticles(dt: number) {
    const ctx = this.getContext2D();
    if (!ctx) return;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vrot * dt;
      const t = p.life / p.maxLife;
      const alpha = t < 0.2 ? t / 0.2 : 1 - (t - 0.2) / 0.8;

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha * 0.9));
      ctx.fillStyle = p.color;
      if (p.kind === 'star') {
        drawFourPointStar(ctx, p.x, p.y, p.size, p.rot);
      } else if (p.kind === 'heart') {
        drawHeart(ctx, p.x, p.y - p.size * 0.4, p.size);
      } else if (p.kind === 'note') {
        ctx.font = `700 ${Math.round(p.size * 1.45)}px system-ui, sans-serif`;
        ctx.fillText('♪', p.x - p.size * 0.4, p.y);
      } else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 0.45, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }
}
