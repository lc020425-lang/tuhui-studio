import { useEffect, useState } from 'react';
import { Activity, WifiOff } from 'lucide-react';
import { getRuntimeStatus, type RuntimeStatus } from '../../api';
import { Button, Popover } from '../studio-ui';
import styles from './runtime-summary.module.css';

export function RuntimeStatusSummary() {
  const [last, setLast] = useState<{ value: RuntimeStatus; receivedAt: Date } | null>(null);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    let disposed = false; let timer: number | undefined;
    const refresh = async () => {
      try {
        const value = await getRuntimeStatus();
        if (!disposed) { setLast({ value, receivedAt: new Date() }); setFresh(true); }
      } catch { if (!disposed) setFresh(false); }
      finally { if (!disposed) timer = window.setTimeout(() => void refresh(), 2000); }
    };
    void refresh();
    return () => { disposed = true; window.clearTimeout(timer); };
  }, []);
  const known = fresh && last;
  return <Popover label="任务状态" align="end" trigger={<Button variant="ghost" size="sm" aria-label="任务状态" className={styles.trigger}>
    {known ? <Activity size={15} aria-hidden="true"/> : <WifiOff size={15} aria-hidden="true"/>}
    <span className={styles.desktopText}>{known ? (last.value.images ? `试样 ${last.value.images.generating} · 排队 ${last.value.images.queued} · 兼容请求 ${last.value.active}` : `模型请求 ${last.value.active} · 排队 ${last.value.queued}`) : '状态未知'}</span>
    <span className={styles.mobileText}>{known ? (last.value.images ? `图${last.value.images.generating} · 队${last.value.images.queued}` : `${last.value.active} / ${last.value.limit}`) : '未知'}</span>
  </Button>} content={<div className={styles.details}>
    <p>{fresh ? '已连接本地服务' : '连接不可用，当前状态未知。不会将未收到的统计显示为 0。'}</p>
    {last && <><dl><dt>{fresh ? '当前模型请求' : '上次模型请求'}</dt><dd>{last.value.active}</dd><dt>等待请求</dt><dd>{last.value.queued}</dd><dt>进程请求上限</dt><dd>{last.value.limit}</dd></dl><small>上次更新：{last.receivedAt.toLocaleTimeString()}</small></>}
    {last?.value.images && <dl><dt>试样生成中</dt><dd>{last.value.images.generating}</dd><dt>试样排队</dt><dd>{last.value.images.queued}</dd><dt>试样保存中</dt><dd>{last.value.images.saving}</dd><dt>需要核对结果</dt><dd>{last.value.images.unknown}</dd><dt>本人试样任务</dt><dd>{last.value.images.mine}</dd></dl>}<p className={styles.note}>兼容入口统计本进程模型请求；试样按数据库中的图片子任务统计。两者是不同执行通道，不重复相加，也不代表整站已统一调度。</p>
  </div>} />;
}
