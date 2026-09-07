/** Fixed, localized messages only: never expose filesystem, database or updater exceptions. */
export const updateErrors = {
  BUSY: [409, '已有更新操作正在进行，请刷新状态并等待；不要重复执行容器替换。'],
  RECOVERY_REQUIRED: [409, '上次操作需要恢复。可用时执行已记录的兼容回滚，否则请管理员单独审核恢复方案。'],
  CHECK_REQUIRED: [409, '请先检查发布信息，并确认准确的目标版本后再升级。'],
  VERSION_ORDER: [409, '升级必须选择更新的稳定版本；回滚只能使用本机记录的兼容版本。'],
  ROLLBACK_UNSAFE: [409, '没有匹配的安全回滚版本。迁移指纹和数据兼容代次必须同时相同；不会自动恢复或覆盖数据库。'],
  UPDATES_NOT_CONFIGURED: [503, '尚未配置更新服务。请在服务器配置独立更新器和机器认证凭证。'],
  UPDATER_UNAVAILABLE: [503, '更新器暂时不可用，请检查服务与配置；不要盲目重试升级，中断操作可能需要人工恢复。'],
  UPDATE_CONFLICT: [409, '当前状态不允许此更新操作，请刷新状态并检查正在执行的操作或恢复要求。'],
  INVALID_UPDATE_REQUEST: [400, '更新参数无效。检查更新请提交空对象；升级或回滚只能提交稳定版本号。'],
  UPDATE_BODY_TOO_LARGE: [413, '更新请求不能超过 4 KiB。'],
  UPDATE_AUTH_UNAVAILABLE: [503, '暂时无法验证管理员身份，请稍后重试。'],
  UPDATE_SESSION_INVALID: [401, '当前登录会话已失效，请重新登录。'],
  UPDATE_ADMIN_REQUIRED: [403, '此更新操作需要当前有效的管理员权限。'],
  UPDATE_MACHINE_UNAUTHORIZED: [401, '此接口需要有效的更新器机器认证凭证。'],
  UPDATE_STATUS_UNAVAILABLE: [503, '无法确认更新前的任务排空状态，必须先确认所有必要任务状态均可读取。'],
  UPDATE_ROUTE_NOT_FOUND: [404, '更新接口不存在。'],
} as const;
export class UpdateError extends Error {
  constructor(readonly code: keyof typeof updateErrors) { super(updateErrors[code][1]); }
  get statusCode(): number { return updateErrors[this.code][0]; }
}
