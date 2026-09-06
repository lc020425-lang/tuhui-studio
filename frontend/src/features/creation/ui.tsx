import {CreationDirtyContext} from './dirtyRegistry';
import { useEffect, useContext, useCallback, useId, useRef, useState, type ReactNode, type SelectHTMLAttributes } from 'react';
import { Button, Dialog } from '../../components/studio-ui';
import { responseStatus } from '../assets/validation';
import styles from './creation.module.css';
export function Choice({ label, children, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; children: ReactNode }) {
  const id = useId();
  return <label className={styles.field} htmlFor={id}><span>{label}</span><select {...props} id={id} className={styles.select}>{children}</select></label>;
}
export function Notice({ children, error = false }: { children: ReactNode; error?: boolean }) { return <div className={error ? styles.error : styles.notice} role={error ? 'alert' : 'status'}>{children}</div>; }
export function creationError(error: unknown, mutation = false): string {
  if (error instanceof Error && error.message === 'creation-body-too-large') return '资料总量超过 64 KiB，请缩短文字或减少引用后再保存。';
  switch (responseStatus(error)) {
    case 400: return '资料未通过校验，请核对需求、素材版本、规则版本和模型配置。';
    case 401: return '登录状态已失效，请重新登录。';
    case 403: case 404: return '当前账号无权访问，或项目、方案、素材、规则已不可用。';
    case 409: return '版本冲突或输入已过期，请刷新核对后再操作；不会自动覆盖。';
    case 429: return '策划容量已满，请稍后手动检查；不会自动重试模型。';
    default: return mutation ? '连接中断，操作结果尚未确认。请先刷新核对，避免重复提交。' : '暂时无法读取，请检查连接后刷新。';
  }
}
export function DiscardConfirmation({ open, onCancel, onConfirm }: { open: boolean; onCancel: () => void; onConfirm: () => void }) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return <Dialog open={open} onOpenChange={value => { if (!value) onCancel(); }} title="放弃未保存的修改？" description="仅丢弃此页尚未保存的输入，不会撤销已提交的服务端操作。" initialFocusRef={cancelRef}
    footer={<><Button ref={cancelRef} variant="secondary" onClick={onCancel}>继续编辑</Button><Button variant="danger" onClick={onConfirm}>放弃修改并继续</Button></>}>
    <p>离开页面、切换项目或方案、刷新后，未保存内容无法恢复。</p>
  </Dialog>;
}
export function useDiscardGuard() {
  const registry=useContext(CreationDirtyContext);
  const pending = useRef<(() => void) | null>(null);
  const [open, setOpen] = useState(false);
  const request = (dirty: boolean, action: () => void) => {
    if (pending.current) return;
    if (!dirty) { action(); return; }
    pending.current = action; setOpen(true);
  };
  const cancel = useCallback(() => { pending.current = null; setOpen(false); }, []);
  useEffect(()=>{if(registry?.blocked)cancel();},[registry?.blocked,cancel]);
  return { request, cancel, dialog: <DiscardConfirmation open={open && !registry?.blocked} onCancel={cancel} onConfirm={() => { const action = pending.current; cancel(); action?.(); }} /> };
}
const dependencyLabels: Record<string, string> = {
  'A selected material is unavailable or its scope changed': '素材已不可用或访问范围发生变化，请移除失效引用并重新保存。',
  'The personal Skill is unavailable or was archived': '个人规则已不可用或已归档，请重新选择可读版本并保存。',
  'The project or scheme is archived': '项目或方案已归档，请先恢复后再编辑。',
  'The platform is disabled': '当前平台已停用，请明确选择可用平台并保存。',
  'Project facts or platform rules changed; review and save the requirements again': '项目事实或平台规范已更新，请重新核对并保存资料；旧方向不能直接采用。',
};
export function dependencyLabel(message: string): string { return dependencyLabels[message] || (/\p{Script=Han}/u.test(message) ? message : '资料依赖或访问权限已变化，请核对并重新保存。'); }
