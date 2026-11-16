import { useEffect, useState } from 'react';
import { Bell, BellOff, BellRing } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  completionNoticePermission,
  completionNoticesEnabled,
  requestCompletionNotices,
  setCompletionNoticesEnabled,
} from '../../services/completionNotice';

export function CompletionNoticeButton() {
  const [permission, setPermission] = useState(completionNoticePermission);
  const [enabled, setEnabled] = useState(completionNoticesEnabled);
  const [busy, setBusy] = useState(false);
  const active = permission === 'granted' && enabled;

  useEffect(() => {
    const sync = () => setPermission(completionNoticePermission());
    window.addEventListener('focus', sync);
    return () => window.removeEventListener('focus', sync);
  }, []);

  if (permission === 'unsupported') return null;

  const toggle = async () => {
    if (busy) return;
    if (permission === 'denied') {
      toast.error('浏览器已阻止通知，请在地址栏的网站设置中允许通知。');
      return;
    }
    if (active) {
      setCompletionNoticesEnabled(false);
      setEnabled(false);
      toast.success('已关闭生图完成通知');
      return;
    }
    setBusy(true);
    try {
      const next = await requestCompletionNotices();
      setPermission(next);
      setEnabled(completionNoticesEnabled());
      if (next === 'granted') toast.success('已开启生图完成通知，切换到其他标签页或应用时也会提醒。');
      else if (next === 'denied') toast.error('通知权限未获允许，可在地址栏的网站设置中开启。');
    } finally {
      setBusy(false);
    }
  };

  const label = permission === 'denied' ? '生图完成通知已被浏览器阻止' : active ? '关闭生图完成通知' : '开启生图完成通知';
  const Icon = permission === 'denied' ? BellOff : active ? BellRing : Bell;
  return (
    <button type="button" className="icon-btn completion-notice-button" aria-label={label} title={label} aria-pressed={active} disabled={busy} onClick={() => void toggle()}>
      <Icon size={17} aria-hidden="true" />
    </button>
  );
}
