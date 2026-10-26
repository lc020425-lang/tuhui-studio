export type GenerationPhase = 'request' | 'generate' | 'download';
export type GenerationTimings = Partial<Record<GenerationPhase, number>>;

export interface GenerationProgress {
  phase: GenerationPhase;
  attempt?: number | null;
  timings?: GenerationTimings | null;
  phaseStartedAt?: number | null;
}

const listeners = new Set<() => void>();
// ponytail: one shared progress for canvas nodes. Per-node progress if concurrent jobs diverge.
let progress: GenerationProgress = { phase: 'request' };

function sameProgress(left: GenerationProgress, right: GenerationProgress) {
  return left.phase === right.phase
    && left.attempt === right.attempt
    && left.phaseStartedAt === right.phaseStartedAt
    && left.timings?.request === right.timings?.request
    && left.timings?.generate === right.timings?.generate
    && left.timings?.download === right.timings?.download;
}

export function publishGenerationProgress(next: GenerationProgress) {
  if (sameProgress(progress, next)) return;
  progress = next;
  listeners.forEach(listener => listener());
}

export function publishGenerationPhase(next: GenerationPhase) {
  publishGenerationProgress({ phase: next, attempt: null, timings: null, phaseStartedAt: null });
}

export function subscribeGenerationPhase(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getGenerationProgress(): GenerationProgress {
  return progress;
}

export function getGenerationPhase(): GenerationPhase {
  return progress.phase;
}
