import { useEffect, useState } from 'react';
import { GenerationPhase, GenerationTimings } from '../../lib/generationPhase';

const STEPS: Array<{ id: GenerationPhase; label: string }> = [
  { id: 'request', label: '上游请求' },
  { id: 'generate', label: '模型生成' },
  { id: 'download', label: '回传保存' },
];

export function generationPhaseIndex(phase?: string | null) {
  const index = STEPS.findIndex(step => step.id === phase);
  return index < 0 ? 0 : index;
}

export function generationPhaseLabel(phase?: string | null) {
  return STEPS[generationPhaseIndex(phase)].label;
}

export function formatPhaseDuration(ms?: number | null) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m${String(total % 60).padStart(2, '0')}s`;
}

export function formatGenerationTimings(timings?: GenerationTimings | null) {
  if (!timings) return '';
  return STEPS.flatMap(step => {
    const text = formatPhaseDuration(timings[step.id]);
    return text ? [`${step.label} ${text}`] : [];
  }).join(' · ');
}

/** Waiting feels shorter when the user knows roughly how long it usually takes. */
function ExpectedProgress({ elapsed, expectedMs }: { elapsed: number; expectedMs: number }) {
  const ratio = Math.min(0.95, elapsed / expectedMs);
  const overdue = elapsed > expectedMs;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, fontSize: 11, opacity: 0.85 }}>
      <div role="progressbar" aria-label="预计进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)}
        style={{ width: 160, height: 3, borderRadius: 99, overflow: 'hidden', background: 'color-mix(in srgb, currentColor 15%, transparent)' }}>
        <div style={{ width: `${ratio * 100}%`, height: '100%', borderRadius: 99, background: 'currentColor', transition: 'width 0.4s linear' }} />
      </div>
      <span>{overdue ? '比平时慢一些，仍在生成' : `预计约 ${formatPhaseDuration(expectedMs)}`} · 已等 {formatPhaseDuration(elapsed)}</span>
    </div>
  );
}

export function GenerationFlow({
  phase,
  attempt,
  timings,
  phaseStartedAt,
  startedAt,
  expectedMs,
}: {
  phase?: string | null;
  attempt?: number | null;
  timings?: GenerationTimings | null;
  phaseStartedAt?: number | null;
  /** Local submit time; with expectedMs it shows how far along a typical run would be. */
  startedAt?: number | null;
  expectedMs?: number | null;
}) {
  const current = generationPhaseIndex(phase);
  const [now, setNow] = useState(() => Date.now());
  const showsExpected = Boolean(startedAt && expectedMs && expectedMs > 0);
  useEffect(() => {
    if (!phaseStartedAt && !showsExpected) return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(timer);
  }, [phase, phaseStartedAt, showsExpected]);

  const elapsed = (id: GenerationPhase, index: number) => {
    if (index === current && phaseStartedAt) return Math.max(0, now - phaseStartedAt);
    return timings?.[id];
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
      {attempt ? <span>第{attempt}次</span> : null}
      <ol aria-label="出图进度" style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: 8, margin: 0, padding: 0, listStyle: 'none', fontSize: 12, lineHeight: 1.4 }}>
        {STEPS.map((step, index) => {
          const time = formatPhaseDuration(elapsed(step.id, index));
          return (
            <li key={step.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, opacity: index > current ? 0.4 : 1, fontWeight: index === current ? 600 : 400 }}>
              {index > 0 && <span aria-hidden="true" style={{ opacity: 0.45, fontWeight: 400 }}>→</span>}
              <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 99, background: 'currentColor', opacity: index === current ? 1 : 0.35, boxShadow: index === current ? '0 0 0 3px color-mix(in srgb, currentColor 18%, transparent)' : undefined }} />
              <span>{step.label}{time ? ` ${time}` : ''}</span>
            </li>
          );
        })}
      </ol>
      {showsExpected ? <ExpectedProgress elapsed={Math.max(0, now - startedAt!)} expectedMs={expectedMs!} /> : null}
    </div>
  );
}
