import { useEffect } from 'react';
import { motion } from 'framer-motion';
import { OverlayPortal } from '../common/OverlayPortal';

export function AppleHelloOverlay({ onComplete }: { userName?: string; onComplete: () => void }) {
  useEffect(() => {
    const finish = (event: KeyboardEvent) => {
      if (['Escape', ' ', 'Enter'].includes(event.key)) onComplete();
    };
    window.addEventListener('keydown', finish);
    const timer = window.setTimeout(onComplete, 2_500);
    return () => {
      window.removeEventListener('keydown', finish);
      window.clearTimeout(timer);
    };
  }, [onComplete]);

  return (
    <OverlayPortal>
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
      onClick={onComplete}
      className="fixed inset-0 z-[120] flex cursor-pointer select-none items-center justify-center overflow-hidden bg-transparent"
      role="dialog"
      aria-modal="true"
      aria-label="登录成功"
    >
      <svg
        viewBox="0 0 380 130"
        className="h-[clamp(74px,12vw,132px)] w-[clamp(216px,34vw,390px)] drop-shadow-[0_3px_16px_rgba(0,0,0,0.18)]"
        fill="none"
        aria-hidden="true"
      >
        <motion.path
          d="M35 95C32 40 52 15 62 18C70 20 60 70 48 95C42 108 65 105 75 80C82 62 92 60 95 68C98 78 88 95 105 95C118 95 128 85 132 72C136 58 122 55 115 65C108 75 112 95 130 95C148 95 155 70 158 35C160 15 172 15 172 32C172 55 162 95 178 95C190 95 198 70 202 35C205 15 218 15 218 32C218 55 208 95 225 95C242 95 252 82 258 68C265 52 250 50 242 62C235 72 240 95 258 95C275 95 290 85 298 70"
          stroke="currentColor"
          strokeWidth="5.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={{ pathLength: 0, opacity: 0 }}
          animate={{ pathLength: 1, opacity: 1 }}
          transition={{ pathLength: { duration: 1.45, ease: [0.16, 1, 0.3, 1] }, opacity: { duration: 0.25 } }}
          className="text-[var(--accent-primary)]"
        />
        <motion.circle
          cx="298"
          cy="70"
          r="3.5"
          fill="currentColor"
          initial={{ scale: 0, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ delay: 1.4, duration: 0.2 }}
          className="text-[var(--accent-primary)]"
        />
      </svg>
    </motion.div>
    </OverlayPortal>
  );
}
