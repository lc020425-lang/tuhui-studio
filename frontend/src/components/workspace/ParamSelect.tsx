import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

/** Native select styled as a compact parameter control; keeps keyboard and screen-reader behavior. */
export function ParamSelect({ value, onChange, children, ariaLabel, disabled, block = false, className = '' }: {
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  ariaLabel: string;
  disabled?: boolean;
  /** Full-width form control instead of a compact chip. */
  block?: boolean;
  className?: string;
}) {
  return (
    <span className={'select-wrap' + (block ? ' is-block' : '') + (className ? ' ' + className : '')}>
      <select aria-label={ariaLabel} disabled={disabled} value={value} onChange={event => onChange(event.target.value)}>
        {children}
      </select>
      <ChevronDown size={14} aria-hidden="true" />
    </span>
  );
}
