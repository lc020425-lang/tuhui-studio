export type Action = 'idle' | 'wave' | 'happy' | 'drag' | 'thinking' | 'sleep' | 'eat' | 'whale';
export class PetPlayer {
  private current: Action = 'idle';
  private frozen = false;
  constructor(
    private video: HTMLVideoElement,
    private base: string,
  ) {
    video.muted = true;
    video.playsInline = true;
    video.poster = new URL('poster.webp', this.base).href;
    video.addEventListener('ended', () => {
      if (this.current !== 'idle') this.play('idle');
    });
    video.addEventListener('error', () => {
      video.classList.add('media-fallback');
    });
  }
  setBase(base: string) {
    this.base = base;
    this.video.poster = new URL('poster.webp', base).href;
    this.play('idle');
  }
  setMotion(enabled: boolean) {
    this.frozen = !enabled;
    if (this.frozen) {
      this.video.pause();
      this.video.classList.add('media-fallback');
    } else {
      this.video.classList.remove('media-fallback');
      this.video.play().catch(() => {});
    }
  }
  play(action: Action) {
    this.current = action;
    this.video.classList.remove('media-fallback');
    this.video.loop = ['idle', 'thinking', 'sleep'].includes(action);
    this.video.src = new URL(action + '.webm', this.base).href;
    if (this.frozen) {
      this.video.classList.add('media-fallback');
      this.video.load();
    } else this.video.play().catch(() => {});
  }
  pause() {
    this.video.pause();
  }
  resume() {
    if (!this.frozen) this.video.play().catch(() => {});
  }
}
