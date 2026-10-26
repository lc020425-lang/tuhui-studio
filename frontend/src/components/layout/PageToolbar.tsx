import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

type ToolbarSlot = { element: HTMLElement | null } | null;

const ToolbarSlotContext = createContext<ToolbarSlot>(null);

export const PageToolbarSlotProvider = ToolbarSlotContext.Provider;

/**
 * Page tabs and actions render in the shell top bar, so pages don't stack a second header.
 * Outside the shell (isolated tests, standalone use) they stay inline.
 */
export function PageToolbar({ children }: { children: ReactNode }) {
  const slot = useContext(ToolbarSlotContext);
  if (!slot) return <div className="page-toolbar-inline">{children}</div>;
  return slot.element ? createPortal(children, slot.element) : null;
}
