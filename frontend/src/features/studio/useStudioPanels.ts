import { useCallback, useEffect, useState } from 'react';

type Side = 'left' | 'right';

/** Keep wide-screen preferences separate from the single narrow-screen drawer. */
export function useStudioPanels() {
  const [query] = useState(() => typeof window === 'undefined' ? null : window.matchMedia?.('(max-width: 1279px)'));
  const [compact, setCompact] = useState(Boolean(query?.matches));
  const [wide, setWide] = useState({ left: true, right: true });
  const [drawer, setDrawer] = useState<Side | null>(null);
  const dismiss = useCallback(() => setDrawer(null), []);

  useEffect(() => {
    if (!query) return;
    const onChange = () => {
      setCompact(query.matches);
      setDrawer(null);
    };
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, [query]);

  useEffect(() => {
    if (!drawer) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) dismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer, dismiss]);

  const toggle = (side: Side) => {
    if (compact) setDrawer(current => current === side ? null : side);
    else setWide(current => ({ ...current, [side]: !current[side] }));
  };

  return {
    leftOpen: compact ? drawer === 'left' : wide.left,
    rightOpen: compact ? drawer === 'right' : wide.right,
    onDismissDrawer: compact && drawer ? dismiss : undefined,
    toggle,
  };
}
