import { forwardRef, useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { LoaderCircle } from 'lucide-react';
import { classes } from './scope';
import styles from './studio-ui.module.css';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg' | 'icon';
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading = false, disabled, type = 'button', className, children, ...props }, ref,
) {
  return (
    <button {...props} ref={ref} type={type} disabled={disabled || loading}
      aria-busy={loading || props['aria-busy']} data-studio-ui=""
      className={classes(styles.scope, styles.button, styles[variant], styles[`size-${size}`], className)}>
      {loading && <LoaderCircle size={16} className={styles.spinner} aria-hidden="true" />}
      {children}
    </button>
  );
});

export interface FieldTextProps {
  label?: ReactNode;
  description?: ReactNode;
  error?: ReactNode;
}

interface FieldFrameProps extends FieldTextProps {
  id: string;
  required?: boolean;
  children: ReactNode;
}

/** Internal shared label/help/error layout; callers keep ownership of control state. */
export function FieldFrame({ id, label, description, error, required, children }: FieldFrameProps) {
  return (
    <div data-studio-ui="" className={classes(styles.scope, styles.field)}>
      {label != null && <label id={`${id}-label`} htmlFor={id} className={styles.label}>
        {label}{required && <span aria-hidden="true" className={styles.required}> *</span>}
      </label>}
      {children}
      {description && <div id={`${id}-description`} className={styles.help}>{description}</div>}
      {error && <div id={`${id}-error`} className={styles.error} role="alert">{error}</div>}
    </div>
  );
}

export function describedBy(id: string, description: ReactNode, error: ReactNode, existing?: string): string | undefined {
  return [existing, description ? `${id}-description` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement>, FieldTextProps {}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { label, description, error, id: suppliedId, className, required, ...props }, ref,
) {
  const generatedId = useId();
  const id = suppliedId || generatedId;
  return <FieldFrame id={id} label={label} description={description} error={error} required={required}>
    <input {...props} ref={ref} id={id} required={required}
      aria-invalid={error ? true : props['aria-invalid']}
      aria-describedby={describedBy(id, description, error, props['aria-describedby'])}
      className={classes(styles.input, className)} />
  </FieldFrame>;
});

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement>, FieldTextProps {}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { label, description, error, id: suppliedId, className, required, rows = 4, ...props }, ref,
) {
  const generatedId = useId();
  const id = suppliedId || generatedId;
  return <FieldFrame id={id} label={label} description={description} error={error} required={required}>
    <textarea {...props} ref={ref} id={id} required={required} rows={rows}
      aria-invalid={error ? true : props['aria-invalid']}
      aria-describedby={describedBy(id, description, error, props['aria-describedby'])}
      className={classes(styles.input, styles.textarea, className)} />
  </FieldFrame>;
});
