import { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Globe2,
  HardDrive,
  MessageSquare,
  RefreshCw,
  Save,
  Settings2,
  ShieldCheck,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  AdminFeedback,
  CleanupScope,
  StorageInfo,
  WasteImageCleanupResult,
  WasteImagePreview,
  cleanupWasteImages,
  deleteAdminFeedback,
  getAdminFeedback,
  getSiteConfig,
  getStorageInfo,
  getWasteImages,
  trimServerMemory,
  updateSiteConfig,
} from '../../api';
import { AdminPasswordForm } from './AdminPasswordForm';
import { OutboundProxySection } from './OutboundProxySection';
import { RequestFeedback, useAdminRequest } from './adminRequests';
import { useApplicationProfile } from '../../contexts/ApplicationProfile';
import { GeneralSettingsSection } from './settings/GeneralSettingsSection';
import { GenerationStorageSection } from './settings/GenerationStorageSection';
import { NetworkServicesSection } from './settings/NetworkServicesSection';
import { ALLOWED_SITE_CONFIG_KEYS, announcementRevision } from './settings/SettingsFieldCard';
import { UserFeedbackSection } from './settings/UserFeedbackSection';

const SETTINGS_SECTIONS = [
  { id: 'general', label: '基础与公告', icon: Settings2 },
  { id: 'generation', label: '生成与存储', icon: HardDrive },
  { id: 'network', label: '网络与接口', icon: Globe2 },
  { id: 'feedback', label: '用户反馈', icon: MessageSquare },
  { id: 'security', label: '账户安全', icon: ShieldCheck },
] as const;

type SettingsSection = (typeof SETTINGS_SECTIONS)[number]['id'];

export function SettingsTab({ onSiteSaved }: { onSiteSaved?: () => void }) {
  const profile = useApplicationProfile();
  const [section, setSection] = useState<SettingsSection>('general');
  const [config, setConfig] = useState<Record<string, string>>({});
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [feedback, setFeedback] = useState<AdminFeedback[]>([]);
  const [wastePreview, setWastePreview] = useState<WasteImagePreview | null>(null);
  const [wasteCleanupResult, setWasteCleanupResult] = useState<WasteImageCleanupResult | null>(null);
  const [cleanupScope, setCleanupScope] = useState<CleanupScope>('all_unkept');
  const [wasteBusy, setWasteBusy] = useState<'scan' | 'clean' | 'trim' | ''>('');

  const request = useAdminRequest('站点设置加载失败');
  const storageRequest = useAdminRequest('存储信息加载失败');
  const feedbackRequest = useAdminRequest('用户反馈加载失败');
  const saving = useAdminRequest('保存站点设置失败');

  const load = () => request.run(getSiteConfig, setConfig);
  const loadStorage = () => storageRequest.run(getStorageInfo, setStorage);
  const loadFeedback = () => feedbackRequest.run(getAdminFeedback, result => setFeedback(result.items));

  const refreshAll = () => {
    void load();
    void loadStorage();
    void loadFeedback();
  };

  useEffect(() => {
    refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const update = (patch: Record<string, string>) => setConfig(current => ({ ...current, ...patch }));

  const save = () => {
    const payload = Object.fromEntries(
      ALLOWED_SITE_CONFIG_KEYS.filter(key => config[key] !== undefined).map(key => [key, config[key]]),
    );
    if (payload.announcement_enabled === 'true') {
      if (!payload.announcement_title?.trim()) {
        toast.error('启用公告时请填写标题');
        return;
      }
      if (!payload.announcement_content?.trim()) {
        toast.error('启用公告时请填写内容');
        return;
      }
    }
    payload.announcement_revision = announcementRevision(
      payload.announcement_enabled || 'false',
      payload.announcement_title || '',
      payload.announcement_content || '',
    );
    void saving.run(
      () => updateSiteConfig(payload),
      () => {
        toast.success('配置已保存');
        void load();
        void loadStorage();
        onSiteSaved?.();
      },
    );
  };

  const scanWaste = async (targetScope: CleanupScope = cleanupScope) => {
    setWasteBusy('scan');
    setWasteCleanupResult(null);
    try {
      const preview = await getWasteImages(targetScope);
      setWastePreview(preview);
      if (preview.eligibleCount === 0 && !preview.prunableLogCount) {
        toast.success('扫描完成，当前范围内暂无可清理的冗余文件');
      } else {
        toast.success(`发现 ${preview.eligibleCount} 张可清理图片`);
      }
    } catch {
      toast.error('扫描废片失败，请稍后重试');
    } finally {
      setWasteBusy('');
    }
  };

  const runWasteCleanup = async () => {
    if (!window.confirm('确认按当前所选范围清理未保留冗余图片并释放缓存内存？已「本人保留」与作品集图片受白名单保护。')) {
      return;
    }
    setWasteBusy('clean');
    try {
      const result = await cleanupWasteImages(cleanupScope);
      setWasteCleanupResult(result);
      toast.success(`清理完成：已清理 ${result.discarded} 张图片，跳过 ${result.skipped} 项`);
      void scanWaste(cleanupScope);
      void loadStorage();
    } catch {
      toast.error('废片清理失败，请查看后台日志');
    } finally {
      setWasteBusy('');
    }
  };

  const handleTrimMemory = async () => {
    setWasteBusy('trim');
    try {
      await trimServerMemory();
      toast.success('已释放图像后处理原生缓存并刷新进程内存状态');
      void loadStorage();
    } catch {
      toast.error('释放缓存内存失败');
    } finally {
      setWasteBusy('');
    }
  };

  const handleDeleteFeedback = (id: string) => {
    void deleteAdminFeedback(id)
      .then(() => setFeedback(current => current.filter(row => row.id !== id)))
      .catch(() => toast.error('删除反馈失败'));
  };

  const saveDisabled = request.loading || !!request.error || saving.loading;

  return (
    <motion.div initial={false} className="admin-settings-view space-y-4">
      <div className="settings-topbar flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2>站点设置</h2>
          <p className="mt-0.5 text-xs text-[var(--fg-muted)]">
            维护站点基础信息、生成存储策略、出站代理及外部接口凭据；切换分组保留未保存草稿。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={request.loading || saving.loading}
            onClick={refreshAll}
            className="btn-ghost inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-xs font-medium"
          >
            <RefreshCw size={13} className={request.loading ? 'animate-spin' : ''} />
            <span>{request.loading ? '刷新中...' : '刷新'}</span>
          </button>
          <button
            type="button"
            disabled={saveDisabled}
            onClick={save}
            className="btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-xs font-semibold"
          >
            <Save size={13} />
            <span>{saving.loading ? '正在保存…' : '保存所有设置'}</span>
          </button>
        </div>
      </div>

      <nav className="settings-navigation" aria-label="设置分类">
        {SETTINGS_SECTIONS.map(item => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setSection(item.id)}
              aria-pressed={active}
              className={active ? 'active' : ''}
            >
              <Icon size={14} strokeWidth={1.85} aria-hidden="true" />
              <span>{item.label}</span>
              {item.id === 'feedback' && feedback.length > 0 && (
                <small aria-hidden="true">{feedback.length}</small>
              )}
            </button>
          );
        })}
      </nav>

      <div className="settings-main space-y-4">
        <RequestFeedback request={request} label="站点设置" onRetry={() => void load()} />
        <RequestFeedback request={storageRequest} label="存储信息" onRetry={() => void loadStorage()} />
        <RequestFeedback request={saving} label="站点保存" onRetry={save} />

        <div hidden={section !== 'network'} className="settings-network-proxy">
          <OutboundProxySection />
        </div>

        <fieldset
          hidden={section === 'feedback' || section === 'security'}
          disabled={saveDisabled}
          className="settings-form space-y-4"
        >
          <GeneralSettingsSection
            hidden={section !== 'general'}
            config={config}
            profile={profile}
            onUpdate={update}
          />
          <GenerationStorageSection
            hidden={section !== 'generation'}
            config={config}
            profile={profile}
            storage={storage}
            cleanupScope={cleanupScope}
            wastePreview={wastePreview}
            wasteCleanupResult={wasteCleanupResult}
            wasteBusy={wasteBusy}
            onUpdate={update}
            onChangeCleanupScope={setCleanupScope}
            onScanWaste={nextScope => void scanWaste(nextScope)}
            onRunWasteCleanup={() => void runWasteCleanup()}
            onTrimMemory={() => void handleTrimMemory()}
          />
          <NetworkServicesSection
            hidden={section !== 'network'}
            config={config}
            onUpdate={update}
          />
        </fieldset>

        <UserFeedbackSection
          hidden={section !== 'feedback'}
          feedback={feedback}
          request={feedbackRequest}
          onRetry={() => void loadFeedback()}
          onDelete={handleDeleteFeedback}
        />

        <div hidden={section !== 'security'} className="settings-security">
          <AdminPasswordForm />
        </div>
      </div>
    </motion.div>
  );
}
