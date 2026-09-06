import { useRef, type ComponentPropsWithoutRef, type ReactElement, type ReactNode, type RefObject } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { X } from 'lucide-react';
import { Button } from './controls';
import { classes } from './scope';
import styles from './studio-ui.module.css';

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** A single ref-forwarding button; omitted for externally controlled opening. */
  trigger?: ReactElement;
  closeLabel?: string;
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  initialFocusRef?: RefObject<HTMLElement>;
  /** Recommended when opening without a Radix trigger, especially on initial mount. */
  returnFocusRef?: RefObject<HTMLElement>;
}

export type DrawerProps = Omit<DialogProps, 'size'>;

function Modal({ open, onOpenChange, title, description, children, footer, trigger,
  closeLabel = '关闭对话框', className, size = 'md', initialFocusRef, returnFocusRef, drawer = false,
}: DialogProps & { drawer?: boolean }) {
  const previousFocus = useRef<HTMLElement | null>(null);
  const hasDescription = description != null && description !== false && description !== '';
  return <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
    {trigger && <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>}
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay data-studio-ui="" className={classes(styles.scope, styles.backdrop)} />
      <DialogPrimitive.Content data-studio-ui="" data-studio-overlay={drawer ? 'drawer' : 'dialog'}
        {...(!hasDescription ? { 'aria-describedby': undefined } : {})}
        className={classes(styles.scope, styles.modal, drawer ? styles.drawer : styles.dialog, styles[`dialog-${size}`], className)}
        onOpenAutoFocus={event => {
          previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          if (initialFocusRef?.current) {
            event.preventDefault();
            initialFocusRef.current.focus();
          }
        }}
        onCloseAutoFocus={event => {
          // Keep Radix's trigger restoration by default; support external opening without stealing focus.
          const target = returnFocusRef?.current || (!trigger ? previousFocus.current : null);
          if (target?.isConnected) {
            event.preventDefault();
            target.focus();
          }
        }}>
        <header className={styles.modalHeader}>
          <div className={styles.headingGroup}>
            <DialogPrimitive.Title className={styles.modalTitle}>{title}</DialogPrimitive.Title>
            {hasDescription && <DialogPrimitive.Description className={styles.modalDescription}>{description}</DialogPrimitive.Description>}
          </div>
          <DialogPrimitive.Close asChild>
            <Button variant="ghost" size="icon" aria-label={closeLabel}><X size={18} aria-hidden="true" /></Button>
          </DialogPrimitive.Close>
        </header>
        <div className={styles.modalBody}>{children}</div>
        {footer != null && <footer className={styles.modalFooter}>{footer}</footer>}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  </DialogPrimitive.Root>;
}

export function Dialog(props: DialogProps) {
  return <Modal {...props} />;
}

/** Right-side desktop sheet; a real bottom sheet at <=640px. No simulated drag handle. */
export function Drawer(props: DrawerProps) {
  return <Modal {...props} drawer />;
}

type PrimitivePopoverContentProps = ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>;
export interface PopoverProps extends Pick<PrimitivePopoverContentProps,
  'side' | 'sideOffset' | 'align' | 'alignOffset' | 'avoidCollisions' | 'collisionBoundary' | 'collisionPadding' | 'sticky'> {
  trigger: ReactElement;
  content: ReactNode;
  label: string;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  closeLabel?: string;
  className?: string;
}

export function Popover({ trigger, content, label, open, defaultOpen, onOpenChange,
  closeLabel = '关闭浮层', className, side = 'bottom', sideOffset = 8, align = 'start',
  collisionPadding = 12, ...positionProps
}: PopoverProps) {
  return <PopoverPrimitive.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange}>
    <PopoverPrimitive.Trigger asChild>{trigger}</PopoverPrimitive.Trigger>
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content data-studio-ui="" aria-label={label}
        side={side} sideOffset={sideOffset} align={align} collisionPadding={collisionPadding} {...positionProps}
        className={classes(styles.scope, styles.popover, className)}>
        <div className={styles.popoverHeader}>
          <p className={styles.label}>{label}</p>
          <PopoverPrimitive.Close asChild><Button variant="ghost" size="icon" aria-label={closeLabel}><X size={16} aria-hidden="true" /></Button></PopoverPrimitive.Close>
        </div>
        <div className={styles.popoverBody}>{content}</div>
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  </PopoverPrimitive.Root>;
}
