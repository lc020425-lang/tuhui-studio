import { MessageSquare, Trash2 } from 'lucide-react';
import type { AdminFeedback } from '../../../api';
import { RequestFeedback, type AdminRequestState } from '../adminRequests';

export function UserFeedbackSection({
  hidden,
  feedback,
  request,
  onRetry,
  onDelete,
}: {
  hidden: boolean;
  feedback: AdminFeedback[];
  request: AdminRequestState;
  onRetry: () => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div hidden={hidden}>
      <section className="card space-y-4 rounded-2xl p-5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold uppercase tracking-wide text-[var(--fg)]">用户反馈</h3>
            <p className="mt-0.5 text-xs text-[var(--fg-subtle)]">来自前台工作台成员的使用建议与问题记录</p>
          </div>
          <span className="rounded-full border border-[var(--line)] bg-[var(--bg-subtle)] px-2.5 py-0.5 text-xs font-medium tabular-nums text-[var(--fg-muted)]">
            {feedback.length} 条记录
          </span>
        </div>

        <RequestFeedback request={request} label="用户反馈" onRetry={onRetry} />

        {!request.loading && !request.error && !feedback.length && (
          <div className="settings-empty rounded-xl border border-dashed border-[var(--line)]">
            <MessageSquare size={28} strokeWidth={1.5} />
            <p>暂无反馈</p>
            <span>工作台提交的反馈会显示在这里。</span>
          </div>
        )}

        <div className="grid gap-3">
          {feedback.map(item => (
            <article
              key={item.id}
              className="flex items-start justify-between gap-3 rounded-xl border p-4 text-sm"
              style={{ borderColor: 'var(--line)', background: 'var(--theme-panel-muted)' }}
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-[var(--fg-subtle)]">
                  {item.username} · {new Date(item.createdAt).toLocaleString('zh-CN', { hour12: false })}
                </div>
                <p className="mt-1.5 whitespace-pre-wrap break-words text-[var(--fg)]">{item.content}</p>
              </div>
              <button
                type="button"
                className="app-icon-button shrink-0"
                aria-label={`删除 ${item.username} 的反馈`}
                onClick={() => onDelete(item.id)}
              >
                <Trash2 size={14} />
              </button>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
