import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Globe2, Pencil, Plus, RefreshCw } from 'lucide-react';
import { createCommercePlatform, getAdminCommercePlatforms, updateCommercePlatform, type CommercePlatform } from '../../api';
import { Button, EmptyState, ErrorState, LoadingState, StudioUiScope } from '../../components/studio-ui';
import { PlatformEditor } from './PlatformEditor';
import { errorStatus, togglePayload, validVersion, writeFailure, type PlatformWrite } from './rules';
import type { PlatformSession } from './session';
import { usePlatformRequests } from './requests';
import styles from './platforms.module.css';

type Editor = { item: CommercePlatform | null; key: number };
const ordered = (items: CommercePlatform[]) => [...items].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));

export function PlatformManager({ session }: { session: PlatformSession }) {
  const request = usePlatformRequests(session);
  const [items, setItems] = useState<CommercePlatform[]>([]), [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null), [writeError, setWriteError] = useState<string | null>(null);
  const [pending, setPending] = useState(false), [notice, setNotice] = useState('');
  const [editor, setEditorState] = useState<Editor | null>(null);
  const editorRef = useRef<Editor | null>(null), opener = useRef<HTMLElement | null>(null), editorKey = useRef(0);
  const active = useRef(false), generation = useRef(0), writing = useRef(false), reading = useRef(true), failed = useRef(false);
  const current = useCallback(() => active.current && session.current(), [session]);
  const setEditor = useCallback((value: Editor | null) => { editorRef.current = value; setEditorState(value); }, []);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; generation.current++; };
  }, []);

  const load = useCallback(async (replaceEditor = false) => {
    if (!current() || writing.current) return;
    const ticket = ++generation.current, previousEditor = editorRef.current;
    reading.current = true; setLoading(true); setLoadError(null); setNotice('');
    try {
      const next = await request(getAdminCommercePlatforms);
      if (!current() || ticket !== generation.current) return;
      setItems(ordered(next)); setWriteError(null); failed.current = false;
      if (replaceEditor && previousEditor && editorRef.current === previousEditor) {
        const fresh = previousEditor.item ? next.find(item => item.id === previousEditor.item?.id) : undefined;
        setEditor(fresh ? { item: fresh, key: ++editorKey.current } : null);
        if (previousEditor.item && !fresh) setNotice('平台已不存在，已更新列表。');
      }
    } catch (error) {
      if (!current() || ticket !== generation.current) return;
      const unavailable = errorStatus(error) === 401 || errorStatus(error) === 403;
      if (unavailable) { setItems([]); setEditor(null); }
      failed.current = true;
      setLoadError(unavailable ? '当前登录已失效或没有管理权限，请重新登录或重新加载。' : '未能读取最新平台列表。现有数据暂不可编辑，请重新加载。');
    } finally {
      if (current() && ticket === generation.current) { reading.current = false; setLoading(false); }
    }
  }, [current, setEditor, request]);
  useEffect(() => { void load(); }, [load]);

  const persist = async (item: CommercePlatform | null, value: PlatformWrite) => {
    if (!current() || writing.current || reading.current || failed.current) return;
    if (item && !validVersion(item.rulesVersion)) { failed.current = true; setWriteError('平台版本信息无效，请重新加载最新版本。'); return; }
    writing.current = true; generation.current++; setPending(true); setWriteError(null); setNotice('');
    try {
      const saved = await request(() => item ? updateCommercePlatform(item.id, { ...value, rulesVersion: item.rulesVersion }) : createCommercePlatform(value));
      if (!current()) return;
      // The write returns its authoritative metadata. Never replace it with an
      // older in-flight GET or issue a callback-driven GET in a new session.
      setItems(previous => ordered([...previous.filter(row => row.id !== saved.id), saved]));
      setEditor(null); setNotice('平台已保存。后续规划将读取新的规范版本，历史快照不受影响。');
    } catch (error) {
      if (!current()) return;
      failed.current = true; setWriteError(writeFailure(error));
      if (errorStatus(error) === 401 || errorStatus(error) === 403) { setItems([]); setEditor(null); }
    } finally {
      writing.current = false;
      if (current()) setPending(false);
    }
  };
  const disabled = loading || pending || Boolean(loadError || writeError);
  const open = (button: HTMLElement, item: CommercePlatform | null) => {
    if (!current() || writing.current || reading.current || failed.current || editorRef.current) return;
    opener.current = button; setEditor({ item, key: ++editorKey.current });
  };
  const toggle = (item: CommercePlatform) => {
    if (!current() || writing.current || reading.current || failed.current || editorRef.current) return;
    try { void persist(item, togglePayload(item)); }
    catch (error) { failed.current = true; setWriteError(error instanceof Error ? error.message : '无法安全更新，请重新加载。'); }
  };
  const problem = [writeError, loadError].filter(Boolean).join(' ');
  return <StudioUiScope className={styles.page}>
    <header className={styles.header}>
      <div><p className={styles.eyebrow}>平台规范</p><h1>平台管理</h1><p className={styles.hint}>维护必须要求与推荐默认值。停用后不影响历史方案与规划快照。</p></div>
      <div className={styles.actions}>
        <Button variant="secondary" disabled={pending || Boolean(editor)} onClick={() => { void load(); }}><RefreshCw size={16} aria-hidden="true" />刷新平台列表</Button>
        <Button disabled={disabled || Boolean(editor)} onClick={event => open(event.currentTarget, null)}><Plus size={16} aria-hidden="true" />新增平台</Button>
      </div>
    </header>
    {notice && <p className={styles.notice} role="status">{notice}</p>}
    {!editor && problem && <ErrorState title="平台数据需要重新加载" description={problem} onRetry={() => { void load(); }} retryLabel="重新加载最新版本" retrying={loading} />}
    {loading && !editor && <LoadingState label="正在加载平台…" />}
    {!loading && !problem && items.length === 0 && <EmptyState title="暂无平台" icon={<Globe2 size={32} />} description="只需平台名称即可创建，规则可以稍后补充。" />}
    <div className={styles.list} aria-label="平台列表">{items.map(item => <article className={styles.card} key={item.id}>
      <header className={styles.cardHeader}><Globe2 size={20} aria-hidden="true" /><h2>{item.name}</h2><span className={item.isActive ? styles.active : styles.inactive}>{item.isActive ? '已启用' : '已停用'}</span></header>
      <p className={styles.description}>{item.description || '暂无说明'}</p>
      <p className={styles.hint}>规范 v{item.rulesVersion} · 显示排序 {item.sortOrder}</p>
      <div className={styles.actions}>
        <Button variant="secondary" disabled={disabled || Boolean(editor)} aria-label={`编辑平台 ${item.name}`} onClick={event => open(event.currentTarget, item)}><Pencil size={15} aria-hidden="true" />编辑</Button>
        <Button variant="ghost" disabled={disabled || Boolean(editor) || !validVersion(item.rulesVersion)} aria-label={`${item.isActive ? '停用' : '启用'}平台 ${item.name}`} onClick={() => toggle(item)}>{item.isActive ? '停用' : '启用'}</Button>
      </div>
    </article>)}</div>
    {editor && <PlatformEditor key={editor.key} item={editor.item} returnFocusRef={opener} pending={pending} reloading={loading} failure={problem || null}
      onClose={() => { if (!writing.current && !reading.current) setEditor(null); }} onReload={() => { void load(true); }} onSave={value => { void persist(editor.item, value); }} />}
  </StudioUiScope>;
}
