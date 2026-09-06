export function responseStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = error.response;
  if (!response || typeof response !== 'object' || !('status' in response)) return undefined;
  return typeof response.status === 'number' ? response.status : undefined;
}

// Never render Axios.message, response bodies or validation details: they can echo secrets.
export function managementError(error: unknown, member = false): string {
  const status = responseStatus(error);
  if (status === 401) return '登录已失效，请重新登录后继续。';
  if (status === 403) return '仅管理员可以管理成员和邀请。请确认当前账号权限。';
  if (member && (status === 400 || status === 409)) {
    return status === 409
      ? '未保存：成员资料已更新，或此操作涉及最后一个有效管理员。不能停用或降权最后一个有效管理员；请重新加载成员后再试。'
      : '未保存：请检查角色和账号状态。不能停用或降权最后一个有效管理员。';
  }
  if (status === 400) return '请求未通过校验，请检查角色和有效期后重试。';
  if (status === 409) return '状态已发生变化，请刷新列表确认结果。';
  return '请求未完成，请检查连接并刷新列表确认结果后重试。';
}

export function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '时间未知' : date.toLocaleString('zh-CN', { hour12: false });
}
