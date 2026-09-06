import { forwardRef, type HTMLAttributes } from 'react';
import styles from './studio-ui.module.css';

export function classes(...values: Array<string | undefined | false>): string {
  return values.filter(Boolean).join(' ');
}

export type StudioUiScopeProps = HTMLAttributes<HTMLDivElement>;

/** An explicit light surface. Portals repeat this token scope at their own root. */
export const StudioUiScope = forwardRef<HTMLDivElement, StudioUiScopeProps>(
  function StudioUiScope({ className, ...props }, ref) {
    return <div {...props} ref={ref} data-studio-ui="" className={classes(styles.scope, styles.surface, className)} />;
  },
);
