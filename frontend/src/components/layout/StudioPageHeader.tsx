import type { ReactNode } from 'react';

export function StudioPageHeader({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <header className="studio-page-header">
      <div className="min-w-0 flex-1">
        <p className="studio-page-eyebrow">{eyebrow}</p>
        <h1 className="studio-page-title">{title}</h1>
        {description ? <p className="studio-page-description">{description}</p> : null}
      </div>
      {action ? <div className="studio-page-action">{action}</div> : null}
    </header>
  );
}
