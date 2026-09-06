import { useEffect, useRef, type RefObject } from 'react';
import { Button, ErrorState } from '../../components/studio-ui';
import { DOCUMENT_FIELDS, FIELD_LABELS, type SkillSnapshot, type SkillSummary } from './types';
import styles from './skills.module.css';

export interface OverlayCallbacks { onClose: () => void; returnFocusRef?: RefObject<HTMLElement> }
export function Pagination({ page, hasMore, count, disabled, onPage, label = '技能分页' }: {
  page: number; hasMore?: boolean; count?: number; disabled?: boolean; onPage: (page: number) => void; label?: string;
}) {
  return <nav className={styles.pagination} aria-label={label}>
    <Button variant="secondary" disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}>上一页</Button>
    <span>第 {page} 页{count === undefined ? '' : ` · 本页 ${count} 项`}</span>
    <Button variant="secondary" disabled={disabled || !hasMore || page >= 100000} onClick={() => onPage(page + 1)}>下一页</Button>
  </nav>;
}
export function ActionError({ error, conflict, onReload }: { error?: string; conflict?: boolean; onReload?: () => void }) {
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => { if (error) summary.current?.focus(); }, [error]);
  if (!error) return null;
  return <div ref={summary} role="region" aria-label="操作错误摘要" tabIndex={-1}><ErrorState title={conflict ? '需要重新核对' : '操作未完成'} description={error}
    {...(conflict && onReload ? { onRetry: onReload, retryLabel: '重新读取并放弃草稿' } : {})} /></div>;
}
export function DateText({ value }: { value: string }) {
  const date = new Date(value);
  return <time dateTime={value}>{Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN', { hour12: false })}</time>;
}
export function SkillMetadata({ skill }: { skill: SkillSummary }) {
  return <div className={styles.stack}>
    <dl className={styles.metadata}>
      <div><dt>所有者（只读）</dt><dd>{skill.ownerId}</dd></div>
      <div><dt>创建者（只读）</dt><dd>{skill.createdById}</dd></div>
      <div><dt>修订号</dt><dd>{skill.revision}（用于防止覆盖，不是内容版本号）</dd></div>
      <div><dt>状态</dt><dd>{skill.archivedAt ? '已归档' : '可用'}</dd></div>
      <div><dt>创建时间</dt><dd><DateText value={skill.createdAt} /></dd></div>
      <div><dt>更新时间</dt><dd><DateText value={skill.updatedAt} /></dd></div>
    </dl>
    {skill.sourceSkillId && <section className={styles.provenance} aria-label="副本来源">
      <h3>包内声明的来源（只读）</h3>
      <p>这是独立副本，不会自动同步原技能。来源由导入包声明，不代表作者身份已验证，也不授予访问权限。</p>
      <dl className={styles.metadata}>
        <div><dt>来源技能标识</dt><dd>{skill.sourceSkillId}</dd></div>
        <div><dt>来源版本标识</dt><dd>{skill.sourceVersionId}</dd></div>
        <div><dt>原包摘要</dt><dd>{skill.sourcePackageHash}</dd></div>
      </dl>
    </section>}
  </div>;
}
export function VersionDocument({ version }: { version: SkillSnapshot }) {
  return <section className={styles.stack} aria-label={`版本 ${version.number} 的只读内容`}>
    <div><p className={styles.badge}>内容版本 {version.number} · 只读</p><h3>{version.name}</h3>
      <p className={styles.prose}>{version.description || '暂无说明'}</p>
      <dl className={styles.metadata}>
        <div><dt>版本标识</dt><dd>{version.id}</dd></div>
        <div><dt>版本创建者</dt><dd>{version.createdById}</dd></div>
        <div><dt>版本创建时间</dt><dd><DateText value={version.createdAt} /></dd></div>
      </dl>
    </div>
    <div className={styles.ruleGrid}>{DOCUMENT_FIELDS.map(key => <section key={key} className={styles.ruleSection}>
      <h4>{FIELD_LABELS[key]}</h4><ol>{version.document[key].map((entry, index) => <li key={index} className={styles.prose}>{entry}</li>)}</ol>
    </section>)}</div>
  </section>;
}
