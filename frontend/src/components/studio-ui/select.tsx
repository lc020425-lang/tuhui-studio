import { forwardRef, useId, type ReactNode } from 'react';
import * as SelectPrimitive from '@radix-ui/react-select';
import { Check, ChevronDown, ChevronUp } from 'lucide-react';
import { describedBy, FieldFrame } from './controls';
import { classes } from './scope';
import styles from './studio-ui.module.css';

export interface SelectOption {
  /** Stable, unique, non-empty value. The empty string is reserved for the placeholder. */
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: readonly SelectOption[];
  label: string;
  placeholder?: string;
  description?: ReactNode;
  error?: ReactNode;
  id?: string;
  name?: string;
  disabled?: boolean;
  required?: boolean;
  dir?: 'ltr' | 'rtl';
  className?: string;
  'aria-describedby'?: string;
}

export const Select = forwardRef<HTMLButtonElement, SelectProps>(function Select(
  { value, onValueChange, options, label, placeholder = '请选择', description, error,
    id: suppliedId, name, disabled, required, dir, className, 'aria-describedby': existingDescription }, ref,
) {
  const generatedId = useId();
  const id = suppliedId || generatedId;
  return <FieldFrame id={id} label={label} description={description} error={error} required={required}>
    <SelectPrimitive.Root value={value} onValueChange={onValueChange} name={name} disabled={disabled || options.length === 0} required={required} dir={dir}>
      <SelectPrimitive.Trigger ref={ref} id={id} aria-labelledby={`${id}-label`}
        aria-describedby={describedBy(id, description, error, existingDescription)} aria-invalid={error ? true : undefined}
        className={classes(styles.input, styles.selectTrigger, className)}>
        <SelectPrimitive.Value placeholder={options.length ? placeholder : '暂无可选项'} />
        <SelectPrimitive.Icon asChild><ChevronDown size={16} aria-hidden="true" /></SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content position="popper" sideOffset={6} collisionPadding={12}
          data-studio-ui="" aria-label={label} className={classes(styles.scope, styles.selectContent)}>
          <SelectPrimitive.ScrollUpButton className={styles.selectScroll}><ChevronUp size={16} aria-hidden="true" /></SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className={styles.selectViewport}>
            {options.map(option => <SelectPrimitive.Item key={option.value} value={option.value} disabled={option.disabled}
              textValue={option.label} className={styles.selectItem}>
              <SelectPrimitive.ItemIndicator className={styles.selectIndicator}><Check size={16} aria-hidden="true" /></SelectPrimitive.ItemIndicator>
              <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
            </SelectPrimitive.Item>)}
          </SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className={styles.selectScroll}><ChevronDown size={16} aria-hidden="true" /></SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  </FieldFrame>;
});
