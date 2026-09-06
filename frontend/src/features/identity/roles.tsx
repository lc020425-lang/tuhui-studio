import { useId } from 'react';
import type { Role } from './types';
import styles from './identity.module.css';

export const roleOptions: ReadonlyArray<{ value: Role; label: string }> = [
  { value: 'operator', label: '运营' },
  { value: 'designer', label: '设计' },
  { value: 'reviewer', label: '被授权负责人' },
  { value: 'admin', label: '管理员' },
];

export function RoleBadges({ roles }: { roles: Role[] }) {
  return <ul className={styles.badges} aria-label="角色">
    {roles.map(role => <li className={styles.badge} key={role}>{roleOptions.find(option => option.value === role)?.label || '未知角色'}</li>)}
  </ul>;
}

export function RoleFields({ value, onChange, label, disabled, error }: {
  value: Role[]; onChange: (roles: Role[]) => void; label: string; disabled?: boolean; error?: string;
}) {
  const id = useId();
  return <fieldset className={styles.roleFields} disabled={disabled} aria-describedby={error ? `${id}-error` : undefined}>
    <legend>{label}</legend>
    <div className={styles.roleGrid}>
      {roleOptions.map(option => <label className={styles.check} key={option.value}>
        <input type="checkbox" checked={value.includes(option.value)} onChange={event => {
          const next = new Set(value);
          if (event.target.checked) next.add(option.value); else next.delete(option.value);
          onChange(roleOptions.filter(item => next.has(item.value)).map(item => item.value));
        }} />
        <span>{option.label}</span>
      </label>)}
    </div>
    {error && <p id={`${id}-error`} role="alert" className={styles.error}>{error}</p>}
  </fieldset>;
}
