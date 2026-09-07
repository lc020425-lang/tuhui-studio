/** Trusted display copy, not updater output. Optional log.phase is the only selector. */
export const updateStageMessages = {
  pulling: '正在拉取固定摘要镜像；此阶段不会停止应用。',
  validating: '正在核对镜像内版本与发布清单。',
  draining: '已进入维护，等待活动任务和不确定任务安全结束。',
  backup: '正在为 SQLite 创建一致性快照；不会覆盖旧备份。',
  preflight: '正在隔离副本中检查迁移历史并预演迁移。',
  replacing: '正在替换本项目的应用容器；维护锁仍保持。',
  health: '正在核对新应用的准确版本与数据库健康状态。',
  resuming: '健康验证通过，准备解除维护。',
  completed: '更新操作完成，业务访问已恢复。',
  failed: '更新操作未完成，请查看当前恢复要求；不会自动覆盖数据库。',
  interrupted: '更新操作曾意外中断，请检查恢复要求；不会自动重试容器替换。',
} as const;
export type UpdateLogPhase = keyof typeof updateStageMessages;
export function isUpdateLogPhase(value: unknown): value is UpdateLogPhase {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(updateStageMessages, value);
}
