import type { ReactNode } from 'react';
import { AlertCircle, Images, LoaderCircle } from 'lucide-react';
import { Button } from './controls';
import { classes } from './scope';
import styles from './studio-ui.module.css';

export interface EmptyStateProps {
  title: string;
  description?: ReactNode;
  icon?: ReactNode;
  action?: { label: string; onClick: () => void; disabled?: boolean };
  className?: string;
}

export function EmptyState({ title, description, icon, action, className }: EmptyStateProps) {
  return <section data-studio-ui="" className={classes(styles.scope, styles.state, className)}>
    <span aria-hidden="true" className={styles.stateIcon}>{icon || <Images size={24} />}</span>
    <h3 className={styles.stateTitle}>{title}</h3>
    {description && <div className={styles.stateDescription}>{description}</div>}
    {action && <Button variant="secondary" onClick={action.onClick} disabled={action.disabled}>{action.label}</Button>}
  </section>;
}

export interface ErrorStateProps {
  title?: string;
  description: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  retrying?: boolean;
  className?: string;
}

export function ErrorState({ title = '加载失败', description, onRetry, retryLabel = '重试', retrying, className }: ErrorStateProps) {
  return <section data-studio-ui="" role="alert" className={classes(styles.scope, styles.state, styles.errorState, className)}>
    <AlertCircle size={24} aria-hidden="true" className={styles.error} />
    <h3 className={styles.stateTitle}>{title}</h3>
    <div className={styles.stateDescription}>{description}</div>
    {onRetry && <Button variant="secondary" onClick={onRetry} loading={retrying}>{retryLabel}</Button>}
  </section>;
}

export interface LoadingStateProps {
  label?: string;
  description?: ReactNode;
  className?: string;
}

export function LoadingState({ label = '加载中…', description, className }: LoadingStateProps) {
  return <div data-studio-ui="" role="status" aria-live="polite" aria-busy="true" className={classes(styles.scope, styles.state, className)}>
    <LoaderCircle size={24} aria-hidden="true" className={styles.spinner} />
    <p className={styles.stateTitle}>{label}</p>
    {description && <div className={styles.stateDescription}>{description}</div>}
  </div>;
}
