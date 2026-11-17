import { motion } from 'framer-motion';
import { RefreshCw, XCircle } from 'lucide-react';
import type { AdminUserGroup, ManagedUserDeletionOptions } from '../../../api';
import { OverlayPortal } from '../../common/OverlayPortal';
import { useDialogFocus } from '../../../hooks/useDialogFocus';
import { RequestFeedback, type AdminRequestState } from '../adminRequests';
import type { Account, DeletionUser, TransferDialog } from './accountsTypes';

export function AccountActionModals({
  active,
  personal,
  groupDeletion,
  groupDeletionPending,
  deleteConfirmation,
  transferDialog,
  transferOptions,
  transferSearch,
  transferToUserId,
  noteUser,
  noteDraft,
  passwordUser,
  resetPassword,
  resetPasswordConfirm,
  mutation,
  transferOptionsRequest,
  onCancelGroupDeletion,
  onConfirmRemoveGroup,
  onCloseDeleteConfirmation,
  onDeleteUser,
  onCloseTransferDialog,
  onSetTransferSearch,
  onSetTransferToUserId,
  onLoadTransferOptions,
  onCloseNote,
  onSetNoteDraft,
  onSaveNote,
  onClosePasswordReset,
  onSetResetPassword,
  onSetResetPasswordConfirm,
  onResetUserPassword,
}: {
  active: boolean;
  personal: boolean;
  groupDeletion: AdminUserGroup | null;
  groupDeletionPending: boolean;
  deleteConfirmation: DeletionUser | null;
  transferDialog: TransferDialog | null;
  transferOptions: ManagedUserDeletionOptions | null;
  transferSearch: string;
  transferToUserId: string;
  noteUser: Account | null;
  noteDraft: string;
  passwordUser: Account | null;
  resetPassword: string;
  resetPasswordConfirm: string;
  mutation: AdminRequestState;
  transferOptionsRequest: AdminRequestState;
  onCancelGroupDeletion: () => void;
  onConfirmRemoveGroup: (mode: 'release' | 'delete-users') => void;
  onCloseDeleteConfirmation: () => void;
  onDeleteUser: (user: DeletionUser, cleanupOnly?: boolean, transferTarget?: string) => void;
  onCloseTransferDialog: () => void;
  onSetTransferSearch: (value: string) => void;
  onSetTransferToUserId: (value: string) => void;
  onLoadTransferOptions: (user: DeletionUser) => void;
  onCloseNote: () => void;
  onSetNoteDraft: (value: string) => void;
  onSaveNote: () => void;
  onClosePasswordReset: () => void;
  onSetResetPassword: (value: string) => void;
  onSetResetPasswordConfirm: (value: string) => void;
  onResetUserPassword: () => void;
}) {
  const deleteDialogRef = useDialogFocus<HTMLDivElement>(active && Boolean(deleteConfirmation), onCloseDeleteConfirmation);
  const noteDialogRef = useDialogFocus<HTMLFormElement>(active && Boolean(noteUser), onCloseNote);

  return (
    <>
      {groupDeletion && (
        <OverlayPortal>
          <div className="admin-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4" role="presentation">
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="delete-group-title"
              className="admin-modal w-full max-w-lg space-y-4 rounded-2xl border p-6 shadow-2xl"
            >
              <h3 id="delete-group-title" className="text-base font-semibold">
                删除分组 {groupDeletion.name}
              </h3>
              <p className="text-sm text-[var(--fg-muted)]">
                该分组内仍有用户。取消不会做任何修改；解放分组只移除分组关系；删除分组会同时删除组内用户。
              </p>
              <footer className="flex flex-wrap justify-end gap-2 pt-2">
                <button
                  type="button"
                  className="btn-ghost h-8 rounded-full px-4 text-xs"
                  disabled={groupDeletionPending}
                  onClick={onCancelGroupDeletion}
                >
                  取消
                </button>
                <button
                  type="button"
                  className="btn-secondary h-8 rounded-full px-4 text-xs"
                  disabled={groupDeletionPending}
                  onClick={() => onConfirmRemoveGroup('release')}
                >
                  解放分组
                </button>
                <button
                  type="button"
                  className="btn-danger h-8 rounded-full px-4 text-xs"
                  disabled={groupDeletionPending}
                  onClick={() => onConfirmRemoveGroup('delete-users')}
                >
                  删除分组
                </button>
              </footer>
            </div>
          </div>
        </OverlayPortal>
      )}

      {active && deleteConfirmation && (
        <OverlayPortal>
          <div
            className="admin-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4"
            onMouseDown={event => {
              if (event.target === event.currentTarget) onCloseDeleteConfirmation();
            }}
          >
            <div
              ref={deleteDialogRef}
              tabIndex={-1}
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="delete-user-title"
              aria-describedby="delete-user-consequences"
              className="admin-modal w-full max-w-lg space-y-4 rounded-2xl border p-6 shadow-2xl"
            >
              <header className="flex items-center justify-between">
                <h3 id="delete-user-title" className="text-base font-semibold">
                  删除用户 {deleteConfirmation.username}
                </h3>
                <button
                  type="button"
                  disabled={mutation.loading}
                  onClick={onCloseDeleteConfirmation}
                  className="app-icon-button h-8 w-8 rounded-full"
                  aria-label="关闭删除确认"
                >
                  <XCircle size={17} />
                </button>
              </header>
              <div id="delete-user-consequences" className="space-y-2 text-sm">
                <p>
                  确定删除账号「<strong>{deleteConfirmation.username}</strong>」吗？此操作不可撤销。
                </p>
                <ul className="list-disc space-y-1 pl-5 text-xs text-[var(--theme-text-muted)]">
                  <li>账号将无法继续登录，用户备注、视频与会话记录将删除。</li>
                  <li>已有图片与图片生成记录保留。</li>
                  <li>如果有关联项目或创作方案，将先要求选择接收用户完成移交。</li>
                </ul>
              </div>
              <RequestFeedback request={mutation} label="删除用户" />
              <footer className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={mutation.loading}
                  onClick={onCloseDeleteConfirmation}
                  className="btn-ghost h-8 rounded-full px-4 text-xs"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={mutation.loading}
                  onClick={() => onDeleteUser(deleteConfirmation)}
                  className="btn-danger inline-flex h-8 items-center gap-2 rounded-full px-4 text-xs"
                >
                  {mutation.loading && <RefreshCw size={13} className="animate-spin" />}
                  {mutation.loading ? '删除中…' : '确认删除'}
                </button>
              </footer>
            </div>
          </div>
        </OverlayPortal>
      )}

      {active && transferDialog && (
        <OverlayPortal>
          <div
            className="admin-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-label="移交并删除用户"
            onMouseDown={event => {
              if (event.target === event.currentTarget) onCloseTransferDialog();
            }}
          >
            <motion.div className="admin-modal w-full max-w-md space-y-4 rounded-2xl border p-6 shadow-2xl">
              <header className="flex items-center justify-between">
                <h3 className="text-base font-semibold">移交并删除 {transferDialog.user.username}</h3>
                <button
                  type="button"
                  disabled={mutation.loading}
                  onClick={onCloseTransferDialog}
                  className="app-icon-button h-8 w-8 rounded-full"
                  aria-label="关闭用户移交"
                >
                  <XCircle size={17} />
                </button>
              </header>
              <p className="text-xs leading-relaxed text-[var(--fg-muted)]">
                该账号关联 {transferDialog.references.projects} 个项目、{transferDialog.references.schemes} 个创作方案。请选择接收用户，移交其拥有或创建的项目与方案后再删除账号，历史图片会保留。
              </p>
              <form
                className="flex gap-2"
                onSubmit={event => {
                  event.preventDefault();
                  onLoadTransferOptions(transferDialog.user);
                }}
              >
                <input
                  className="input-field settings-pill-input h-9 min-w-0 flex-1 text-xs"
                  value={transferSearch}
                  onChange={event => {
                    onSetTransferSearch(event.target.value);
                    onSetTransferToUserId('');
                  }}
                  maxLength={64}
                  disabled={mutation.loading}
                  placeholder="搜索接收用户名"
                  aria-label="搜索接收用户"
                />
                <button type="submit" className="btn-ghost h-9 rounded-full px-3.5 text-xs" disabled={mutation.loading}>
                  搜索
                </button>
              </form>
              <RequestFeedback
                request={transferOptionsRequest}
                label="接收用户"
                onRetry={() => onLoadTransferOptions(transferDialog.user)}
              />
              <form
                className="space-y-4"
                onSubmit={event => {
                  event.preventDefault();
                  if (
                    !transferOptionsRequest.loading &&
                    transferOptions?.candidates.some(candidate => candidate.id === transferToUserId)
                  ) {
                    onDeleteUser(transferDialog.user, false, transferToUserId);
                  }
                }}
              >
                <label className="grid gap-1.5 text-xs">
                  <span className="font-medium text-[var(--fg-muted)]">接收用户</span>
                  <select
                    className="input-field settings-pill-input h-9 w-full text-xs"
                    value={transferToUserId}
                    onChange={event => onSetTransferToUserId(event.target.value)}
                    disabled={mutation.loading || transferOptionsRequest.loading || !transferOptions}
                    required
                  >
                    <option value="">请选择接收用户</option>
                    {transferOptions?.candidates.map(candidate => (
                      <option key={candidate.id} value={candidate.id}>
                        {candidate.username}
                      </option>
                    ))}
                  </select>
                </label>
                {transferOptions && !transferOptions.candidates.length && (
                  <p className="text-xs text-amber-500">
                    {personal
                      ? '暂无匹配的活跃接收用户。请搜索站点拥有者；如需新增接收成员，请先切换为团队版。'
                      : '暂无匹配的活跃接收用户，请调整搜索条件，或新增、启用其他账号后刷新候选。'}
                  </p>
                )}
                {transferOptions?.hasMore && (
                  <p className="text-xs text-[var(--fg-subtle)]">当前仅显示前 50 个候选，请搜索用户名缩小范围。</p>
                )}
                <RequestFeedback request={mutation} label="移交删除" />
                <footer className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    disabled={mutation.loading}
                    onClick={onCloseTransferDialog}
                    className="btn-ghost h-8 rounded-full px-4 text-xs"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={
                      mutation.loading ||
                      transferOptionsRequest.loading ||
                      !transferToUserId ||
                      !transferOptions?.candidates.some(candidate => candidate.id === transferToUserId)
                    }
                    className="btn-primary flex h-8 items-center gap-2 rounded-full px-4 text-xs"
                  >
                    {mutation.loading && <RefreshCw size={13} className="animate-spin" />}
                    移交并删除
                  </button>
                </footer>
              </form>
            </motion.div>
          </div>
        </OverlayPortal>
      )}

      {active && noteUser && (
        <OverlayPortal>
          <div
            className="admin-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4"
            onMouseDown={event => {
              if (event.target === event.currentTarget) onCloseNote();
            }}
          >
            <motion.form
              ref={noteDialogRef}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-label="编辑管理员备注"
              onSubmit={event => {
                event.preventDefault();
                onSaveNote();
              }}
              className="admin-modal w-full max-w-lg space-y-4 rounded-2xl border p-6 shadow-2xl"
            >
              <header className="flex items-center justify-between">
                <h3 className="text-base font-semibold">{noteUser.username} · 管理员备注</h3>
                <button
                  type="button"
                  disabled={mutation.loading}
                  onClick={onCloseNote}
                  className="app-icon-button h-8 w-8 rounded-full"
                  aria-label="关闭管理员备注"
                >
                  <XCircle size={17} />
                </button>
              </header>
              <p id="admin-note-privacy" className="text-xs text-[var(--theme-text-muted)]">
                仅管理员可见，不会展示在用户个人资料、画廊或工作台中。
              </p>
              <label className="grid gap-1.5 text-xs">
                <span className="font-medium text-[var(--fg-muted)]">账号备注</span>
                <textarea
                  className="input-field settings-textarea-pill min-h-32 w-full resize-y text-sm"
                  value={noteDraft}
                  onChange={event => onSetNoteDraft(event.target.value)}
                  maxLength={500}
                  disabled={mutation.loading}
                  aria-describedby="admin-note-privacy admin-note-count"
                  placeholder="例如：所属团队、内部称呼或管理说明"
                />
              </label>
              <p id="admin-note-count" className="text-right text-xs text-[var(--theme-text-muted)]">
                {Array.from(noteDraft).length} / 500
              </p>
              <RequestFeedback request={mutation} label="管理员备注" />
              <footer className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  className="btn-ghost h-8 rounded-full px-3.5 text-xs"
                  disabled={mutation.loading || !noteDraft}
                  onClick={() => onSetNoteDraft('')}
                >
                  清空备注
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="btn-ghost h-8 rounded-full px-4 text-xs"
                    disabled={mutation.loading}
                    onClick={onCloseNote}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="btn-primary inline-flex h-8 items-center gap-2 rounded-full px-4 text-xs"
                    disabled={mutation.loading || noteDraft.trim() === (noteUser.adminNote || '')}
                  >
                    {mutation.loading && <RefreshCw size={13} className="animate-spin" />}
                    {mutation.loading ? '保存中…' : '保存备注'}
                  </button>
                </div>
              </footer>
            </motion.form>
          </div>
        </OverlayPortal>
      )}

      {active && passwordUser && (
        <OverlayPortal>
          <div
            className="admin-modal-backdrop fixed inset-0 z-[90] flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-label="重置用户密码"
            onMouseDown={event => {
              if (event.target === event.currentTarget && !mutation.loading) onClosePasswordReset();
            }}
          >
            <motion.form
              onSubmit={event => {
                event.preventDefault();
                onResetUserPassword();
              }}
              className="admin-modal w-full max-w-md space-y-4 rounded-2xl border p-6 shadow-2xl"
            >
              <header className="flex items-center justify-between">
                <h3 className="text-base font-semibold">重置 {passwordUser.username} 的密码</h3>
                <button
                  type="button"
                  disabled={mutation.loading}
                  onClick={onClosePasswordReset}
                  className="app-icon-button h-8 w-8 rounded-full"
                  aria-label="关闭密码重置"
                >
                  <XCircle size={17} />
                </button>
              </header>
              <label className="grid gap-1.5 text-xs">
                <span className="font-medium text-[var(--fg-muted)]">新密码</span>
                <input
                  type="password"
                  value={resetPassword}
                  onChange={event => onSetResetPassword(event.target.value)}
                  minLength={8}
                  maxLength={72}
                  autoComplete="new-password"
                  required
                  disabled={mutation.loading}
                  className="input-field settings-pill-input h-9 text-sm"
                />
              </label>
              <label className="grid gap-1.5 text-xs">
                <span className="font-medium text-[var(--fg-muted)]">确认新密码</span>
                <input
                  type="password"
                  value={resetPasswordConfirm}
                  onChange={event => onSetResetPasswordConfirm(event.target.value)}
                  minLength={8}
                  maxLength={72}
                  autoComplete="new-password"
                  required
                  disabled={mutation.loading}
                  className="input-field settings-pill-input h-9 text-sm"
                />
              </label>
              <p className="text-xs text-[var(--fg-subtle)]">密码重置后，该用户已有登录会话将失效。</p>
              <RequestFeedback request={mutation} label="密码重置" />
              <footer className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={mutation.loading}
                  onClick={onClosePasswordReset}
                  className="btn-ghost h-8 rounded-full px-4 text-xs"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={mutation.loading}
                  className="btn-primary flex h-8 items-center gap-2 rounded-full px-4 text-xs"
                >
                  {mutation.loading && <RefreshCw size={13} className="animate-spin" />}
                  重置密码
                </button>
              </footer>
            </motion.form>
          </div>
        </OverlayPortal>
      )}
    </>
  );
}
