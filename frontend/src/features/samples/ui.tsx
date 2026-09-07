import { useId, type ReactNode, type SelectHTMLAttributes } from 'react';
import { FieldFrame } from '../../components/studio-ui/controls';
import { responseStatus } from '../assets/validation';
import styles from './samples.module.css';

/** Native select, using the same shared Field label/help/error frame as Studio controls. */
export function SampleField({ label, description, children, ...props }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; description?: ReactNode }) {
  const id = useId();
  return <FieldFrame id={id} label={label} description={description}><select {...props} id={id} className={styles.select} aria-describedby={description ? `${id}-description` : undefined}>{children}</select></FieldFrame>;
}
export function SampleNotice({ children, error = false }: { children: ReactNode; error?: boolean }) {
  return <div className={error ? styles.error : styles.notice} role={error ? 'alert' : 'status'}>{children}</div>;
}
export function sampleError(error: unknown): string {
  switch (responseStatus(error)) {
    case 401: return '登录状态已失效，请重新登录。';
    case 403: case 404: return '方案或图片不可访问，请核对当前账号权限。';
    case 409: case 412: return '版本冲突，请刷新核对后再操作；不会自动覆盖。';
    case 400: case 422: return '参数不符合图片任务契约，请核对实际尺寸、质量、数量及参考图。';
    case 429: return '图片任务容量暂满，请稍后手动查询；不会自动重发任务。';
    default: return '暂时无法确认服务器状态，请手动刷新或查询；不会自动重新提交。';
  }
}
export function blockerLabel(code: string) {
  const messages: Record<string, string> = {
    direction_required: '请先采用当前输入版本的文字方向。',
    image_task_model_unavailable: '尚无可调用的图片模型，请联系管理员检查供应商配置和图片任务契约。',
    image_task_contract_missing: '管理员尚未保存图片任务参数契约。',
    api_key_not_configured: '图片供应商未配置 Key，请联系管理员配置。',
  };
  return messages[code] ?? code;
}

/** Only local, code-based guidance; never render an upstream response or credential. */
export function sampleJobHint(code: string): string {
  const messages: Record<string, string> = {
    SOURCE_OR_ACCOUNT_CHANGED: '素材或账号权限已变化，请核对当前产品资料和访问权限。',
    SOURCE_OR_PROVIDER_REJECTED: '任务开始前的素材或模型配置检查未通过，请先核对资料及供应商设置。',
    MODEL_CONFIGURATION_CHANGED: '任务准备期间模型配置或访问条件已变化，本次未发送生成请求。请刷新工作区并核对设置。',
    PROVIDER_REJECTED: '供应商拒绝了请求，请管理员核对调用 Key、额度和图片参数后再决定是否新建一轮。',
    PROMPT_TOO_LARGE: '提示词超出图片接口允许的长度，请精简资料或文字方向后再提交。',
    OUTPUT_FORMAT_UNSUPPORTED: '返回内容不是可保存的完整 PNG 图片；请管理员核对接口输出格式，不会自动下载返回的图片链接。',
    OUTPUT_DIMENSION_MISMATCH: '返回图片的实际尺寸与本轮约定不一致，请管理员核对模型的尺寸支持。',
    OUTCOME_UNKNOWN: '请求结果尚不确定，请管理员先在供应商后台核对；系统不会自动重发，避免重复调用。',
    OUTCOME_MANUALLY_RESOLVED: '管理员已人工核对并释放未知占位，没有再次请求模型。',
    STORAGE_INTERRUPTED: '图片保存曾中断，后台将继续尝试保存已有结果，不会重新请求模型。',
    STORAGE_RETRY_PENDING: '图片暂未保存成功，后台将重试保存已有结果，不会重新请求模型。',
    STORAGE_RETRIES_EXHAUSTED: '图片保存重试已用尽，请管理员检查本地存储和日志；不会自动重新请求模型。',
  };
  return messages[code] ?? '请保留错误代码并联系管理员核对；不会自动重新提交生成请求。';
}
export function isActiveJob(status: string) { return ['queued', 'generating', 'saving'].includes(status); }
export function actualSize(value: string) {
  const match = /^(\d+)x(\d+)$/.exec(value);
  if (!match) return value;
  const width = Number(match[1]), height = Number(match[2]);
  const gcd = (a: number, b: number): number => b ? gcd(b, a % b) : a;
  const divisor = gcd(width, height);
  return divisor ? `${width} × ${height}（${width / divisor}:${height / divisor}）` : value;
}
