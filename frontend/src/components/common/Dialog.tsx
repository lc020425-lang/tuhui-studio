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
        className="dialog-overlay"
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
          className={`dialog w-full ${sizeClasses[size]}`}
          tabIndex={-1}
          onClick={e => e.stopPropagation()}
        >
          {title && (
            <div className="dialog-header">
              <h3 className="dialog-title">{title}</h3>
              <button type="button" onClick={onClose} className="icon-btn" aria-label="关闭">
                <X size={18} />
              </button>
            </div>
          )}
          <div className="dialog-body">{children}</div>
          {footer && <div className="dialog-footer">{footer}</div>}
        </motion.div>
      </motion.div>
    </AnimatePresence>
    </OverlayPortal>
  );
});

Dialog.displayName = 'Dialog';
