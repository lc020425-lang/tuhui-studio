import { useEffect, useRef, useState } from 'react';
import { saveAs } from 'file-saver';
import { Download } from 'lucide-react';
import toast from 'react-hot-toast';
import { downloadImageMaster } from '../../modules/workspace/privateMedia';

const extensions: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

export function MasterDownload({ id, width, height }: {
  id: string;
  width?: number | null;
  height?: number | null;
}) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => request.current?.abort(), [id]);

  const download = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const blob = await downloadImageMaster(id, controller.signal);
      if (controller.signal.aborted) return;
      const extension = extensions[blob.type];
      if (!blob.size || !extension) throw new Error('Invalid image response');
      saveAs(blob, 'tuhui-' + id + '-master.' + extension);
    } catch {
      if (!controller.signal.aborted) toast.error('高清原图下载失败，请检查网络或确认作品是否仍在保留期内');
    } finally {
      request.current = null;
      setBusy(false);
    }
  };

  return (
    <button type="button" className="btn-ghost btn-sm master-download" onClick={() => void download()} disabled={busy}>
      <Download size={14} />
      {busy ? '正在下载…' : '下载高清原图'}
      {width && height ? <span className="tabular">{width}×{height}</span> : null}
    </button>
  );
}
