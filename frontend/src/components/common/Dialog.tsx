import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { OverlayPortal } from './OverlayPortal';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full';
  footer?: React.ReactNode;
}

export const Dialog = React.memo(({
  open,
  onClose,
  title,
  children,
  size = 'md',
  footer
}: DialogProps) => {
  const dialogRef = useDialogFocus<HTMLDivElement>(open, onClose);

  if (!open) return null;

  const sizeClasses = {
    sm: 'max-w-md',
    md: 'max-w-2xl',
    lg: 'max-w-4xl',
    xl: 'max-w-6xl',
    full: 'max-w-[95vw]',
  };

  return (
    <OverlayPortal>
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-[90] flex items-center justify-center bg-black/80 p-4"
        onClick={onClose}
      >
        <motion.div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          initial={{ opacity: 0, scale: 0.96 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.96 }}
          className={`theme-dialog w-full ${sizeClasses[size]} border bg-surface-card shadow-2xl`}
          onClick={e => e.stopPropagation()}
        >
          {title && (
            <div className="flex items-center justify-between border-b px-5 py-4">
              <h3 className="text-base font-semibold">{title}</h3>
              <button onClick={onClose} className="btn-ghost p-1.5" aria-label="关闭">
                <X size={18} />
              </button>
            </div>
          )}
          <div className="overflow-auto">{children}</div>
          {footer && <div className="border-t px-5 py-4">{footer}</div>}
        </motion.div>
      </motion.div>
    </AnimatePresence>
    </OverlayPortal>
  );
});

Dialog.displayName = 'Dialog';
