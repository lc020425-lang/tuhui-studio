import { useId, useMemo, useRef, useState } from 'react';
import {
  ImagePlus,
  Layers,
  LoaderCircle,
  Lock,
  Package,
  PersonStanding,
  ShieldAlert,
  ShieldCheck,
  Shirt,
  Upload,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { Dialog } from '../common/Dialog';
import { useApplicationProfile } from '../../contexts/ApplicationProfile';
import {
  createModelAsset,
  updateModelAsset,
} from '../../modules/model-design/api';
import {
  ASSET_KIND_LABELS,
  type ModelAssetItem,
  type ModelAssetKind,
  type ModelAssetScope,
} from '../../modules/model-design/types';

const CATEGORY_SUGGESTIONS: Record<ModelAssetKind, string[]> = {
  portrait: ['正脸参考', '造型氛围', '品牌签约模特', '欧美模特', '国风模特'],
  costume: ['春季穿搭', '夏季穿搭', '秋季穿搭', '冬季穿搭', '礼服正装', '运动休闲', '中国历代'],
  pose: ['站姿', '坐姿', '走姿', '手持展示', '特写半身', '双人互动'],
  product: ['美妆护肤', '服饰鞋包', '3C数码', '家居生活', '食品饮品', '配饰道具'],
};

const KIND_META: Record<
  ModelAssetKind,
  {
    icon: typeof UserRound;
    namePlaceholder: string;
    subLabel: string;
    subPlaceholder: string;
    tagPlaceholder: string;
    mediaHint: string;
  }
> = {
  portrait: {
    icon: UserRound,
    namePlaceholder: '例如：韩系清爽女模 / 欧美极简面孔',
    subLabel: '发长 / 风格',
    subPlaceholder: '如：长发 / 商务',
    tagPlaceholder: '例如：自然光, 棚拍, 温柔气质, 亚洲面孔',
    mediaHint: '建议上传清晰正面或半身人像',
  },
  costume: {
    icon: Shirt,
    namePlaceholder: '例如：春季米白风衣 / 针织开衫套装',
    subLabel: '现实 / 二次元',
    subPlaceholder: '如：现实',
    tagPlaceholder: '例如：极简, 通勤, 针织, 浅色系',
    mediaHint: '建议上传平铺、挂拍或清晰穿搭图',
  },
  pose: {
    icon: PersonStanding,
    namePlaceholder: '例如：单手插兜站姿 / 手持产品半身',
    subLabel: '拍摄视角',
    subPlaceholder: '如：正面 / 斜前',
    tagPlaceholder: '例如：全身, 电商展示, 自然松弛, 侧身',
    mediaHint: '建议上传轮廓清晰的动作参考图',
  },
  product: {
    icon: Package,
    namePlaceholder: '例如：磨砂玻璃精华瓶 / 哑光陶瓷水杯',
    subLabel: '补充分组',
    subPlaceholder: '如：白底主图（可选）',
    tagPlaceholder: '例如：白底主图, 玻璃质感, 极简包装',
    mediaHint: '建议上传白底图或清晰抠图商品',
  },
};

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(file.type)) {
      reject(new Error('仅支持 PNG、JPG 或 WebP 图片'));
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      reject(new Error('单张图片不能超过 15 MB'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('读取图片失败'));
    };
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function parseTags(raw: string): string[] {
  return raw
    .split(/[,，、\s]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 16);
}

export function UploadModelAssetModal(props: {
  open: boolean;
  initialKind?: ModelAssetKind;
  editingAsset?: ModelAssetItem | null;
  fromGeneration?: { id: string; previewUrl: string; defaultName?: string; defaultPrompt?: string } | null;
  onClose: () => void;
  onSaved: (asset: ModelAssetItem) => void;
}) {
  if (!props.open) return null;
  const formKey = props.editingAsset
    ? `edit:${props.editingAsset.id}`
    : props.fromGeneration
      ? `gen:${props.fromGeneration.id}:${props.initialKind || 'portrait'}`
      : `new:${props.initialKind || 'portrait'}`;
  return <UploadModelAssetForm key={formKey} {...props} />;
}

function UploadModelAssetForm({
  open,
  initialKind = 'portrait',
  editingAsset = null,
  fromGeneration = null,
  onClose,
  onSaved,
}: {
  open: boolean;
  initialKind?: ModelAssetKind;
  editingAsset?: ModelAssetItem | null;
  fromGeneration?: { id: string; previewUrl: string; defaultName?: string; defaultPrompt?: string } | null;
  onClose: () => void;
  onSaved: (asset: ModelAssetItem) => void;
}) {
  const formId = useId();
  const profile = useApplicationProfile();
  const isPersonal = profile?.edition === 'personal';
  const [kind, setKind] = useState<ModelAssetKind>(editingAsset ? editingAsset.kind : initialKind);
  const [name, setName] = useState(
    editingAsset ? editingAsset.name : fromGeneration ? (fromGeneration.defaultName || '成图收录素材') : '',
  );
  const [category, setCategory] = useState(
    editingAsset ? editingAsset.category : (CATEGORY_SUGGESTIONS[initialKind][0] || ''),
  );
  const [subCategory, setSubCategory] = useState(editingAsset ? editingAsset.subCategory : '');
  const [tagsText, setTagsText] = useState(editingAsset ? editingAsset.tags.join(', ') : '');
  const [promptHint, setPromptHint] = useState(
    editingAsset ? editingAsset.promptHint : fromGeneration ? (fromGeneration.defaultPrompt || '').slice(0, 200) : '',
  );
  const [scope, setScope] = useState<ModelAssetScope>(
    editingAsset ? editingAsset.scope : (isPersonal ? 'private' : 'team'),
  );
  const [isNsfw, setIsNsfw] = useState(editingAsset ? editingAsset.isNsfw : false);
  const [imageDataUrl, setImageDataUrl] = useState('');
  const [imageFileName, setImageFileName] = useState('');
  const [depthDataUrl, setDepthDataUrl] = useState('');
  const [isDraggingPrimary, setIsDraggingPrimary] = useState(false);
  const [saving, setSaving] = useState(false);
  const primaryInputRef = useRef<HTMLInputElement>(null);
  const depthInputRef = useRef<HTMLInputElement>(null);

  const kindMeta = KIND_META[kind];
  const parsedTags = useMemo(() => parseTags(tagsText), [tagsText]);
  const canUploadPrimary = !editingAsset && !fromGeneration;

  const handlePickPrimary = async (file: File | undefined) => {
    if (!file) return;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setImageDataUrl(dataUrl);
      setImageFileName(file.name);
      if (!name.trim()) {
        setName(file.name.replace(/\.[^.]+$/, '').slice(0, 48));
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '读取图片失败');
    }
  };

  const handlePickDepth = async (file: File | undefined) => {
    if (!file) return;
    try {
      setDepthDataUrl(await readFileAsDataUrl(file));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '读取深度图失败');
    }
  };

  const handleDropPrimary = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDraggingPrimary(false);
    if (!canUploadPrimary) return;
    const file = event.dataTransfer.files?.[0];
    if (file) void handlePickPrimary(file);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!name.trim()) {
      toast.error('请填写素材名称');
      return;
    }
    const tags = parseTags(tagsText);

    setSaving(true);
    try {
      let saved: ModelAssetItem;
      if (editingAsset) {
        saved = await updateModelAsset(editingAsset.id, {
          name: name.trim(),
          category: category.trim(),
          subCategory: subCategory.trim(),
          tags,
          promptHint: promptHint.trim(),
          scope: isPersonal ? 'private' : scope,
          isNsfw,
        });
        toast.success('素材信息已更新');
      } else {
        if (!fromGeneration && !imageDataUrl) {
          toast.error('请先上传素材主图');
          setSaving(false);
          return;
        }
        saved = await createModelAsset({
          kind,
          name: name.trim(),
          category: category.trim(),
          subCategory: subCategory.trim(),
          tags,
          promptHint: promptHint.trim(),
          ...(fromGeneration ? { fromGenerationId: fromGeneration.id } : { image: imageDataUrl }),
          ...(kind === 'pose' && depthDataUrl ? { depthImage: depthDataUrl } : {}),
          scope: isPersonal ? 'private' : scope,
          isNsfw,
        });
        toast.success(`已收录到「${ASSET_KIND_LABELS[kind]}」自有库`);
      }
      onSaved(saved);
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '保存素材失败');
    } finally {
      setSaving(false);
    }
  };

  const previewSrc = imageDataUrl || fromGeneration?.previewUrl || editingAsset?.thumbUrl || '';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={editingAsset ? '编辑自有素材' : fromGeneration ? '将成图收录到自有素材库' : '上传团队/个人自有素材'}
      size="md"
      footer={
        <div className="md-upload-footer">
          <span className="md-upload-footer-note">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>持久化保存于本地自有库，商业归属清晰可控</span>
          </span>
          <div className="md-upload-footer-actions">
            <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>
              取消
            </button>
            <button type="submit" form={formId} className="btn-primary" disabled={saving}>
              {saving ? <LoaderCircle size={15} className="animate-spin" /> : null}
              <span>{editingAsset ? '保存修改' : '确认收录'}</span>
            </button>
          </div>
        </div>
      }
    >
      <form id={formId} onSubmit={handleSubmit} className="md-upload-body">
        {!editingAsset && (
          <div className="md-upload-kind-bar" role="group" aria-label="素材类型">
            {(Object.keys(ASSET_KIND_LABELS) as ModelAssetKind[]).map(option => {
              const Icon = KIND_META[option].icon;
              const active = kind === option;
              return (
                <button
                  key={option}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setKind(option);
                    setCategory(CATEGORY_SUGGESTIONS[option][0] || '');
                  }}
                  className={`md-upload-kind-btn${active ? ' is-active' : ''}`}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{ASSET_KIND_LABELS[option]}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="md-upload-grid">
          {/* Left column: visual upload & preview stage */}
          <div className="md-upload-media-col">
            <div
              className={`md-upload-dropzone${previewSrc ? ' is-filled' : ''}${isDraggingPrimary ? ' is-dragging' : ''}`}
              onDragOver={e => {
                if (!canUploadPrimary) return;
                e.preventDefault();
                setIsDraggingPrimary(true);
              }}
              onDragLeave={e => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setIsDraggingPrimary(false);
                }
              }}
              onDrop={handleDropPrimary}
            >
              {previewSrc ? (
                <>
                  <img src={previewSrc} alt="素材预览" className="md-upload-preview-img" />
                  {canUploadPrimary && (
                    <>
                      <button
                        type="button"
                        className="md-upload-clear-btn"
                        aria-label="移除已选主图"
                        title="移除主图"
                        onClick={() => {
                          setImageDataUrl('');
                          setImageFileName('');
                          if (primaryInputRef.current) primaryInputRef.current.value = '';
                        }}
                      >
                        <X size={13} />
                      </button>
                      <div className="md-upload-preview-bar">
                        <button
                          type="button"
                          className="md-upload-replace-btn"
                          onClick={() => primaryInputRef.current?.click()}
                        >
                          <Upload size={12} aria-hidden="true" />
                          <span>更换主图</span>
                        </button>
                      </div>
                    </>
                  )}
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => primaryInputRef.current?.click()}
                  className="md-upload-empty-trigger"
                >
                  <span className="md-upload-empty-icon">
                    <ImagePlus size={20} aria-hidden="true" />
                  </span>
                  <strong>{isDraggingPrimary ? '松开即可上传' : '点击或拖拽上传主图'}</strong>
                  <small>PNG · JPG · WebP · ≤ 15MB</small>
                </button>
              )}
            </div>

            {canUploadPrimary && (
              <input
                ref={primaryInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={e => void handlePickPrimary(e.target.files?.[0])}
              />
            )}

            {imageFileName ? (
              <p className="md-upload-media-caption is-file" title={imageFileName}>
                {imageFileName}
              </p>
            ) : (
              <p className="md-upload-media-caption">{kindMeta.mediaHint}</p>
            )}

            {!editingAsset && kind === 'pose' && (
              <div className="md-upload-depth-wrap">
                <input
                  ref={depthInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={e => void handlePickDepth(e.target.files?.[0])}
                />
                {depthDataUrl ? (
                  <div className="md-upload-depth-card is-filled">
                    <img src={depthDataUrl} alt="配对深度图预览" className="md-upload-depth-thumb" />
                    <div className="md-upload-depth-meta">
                      <strong>配对深度图</strong>
                      <button
                        type="button"
                        className="md-upload-depth-link"
                        onClick={() => depthInputRef.current?.click()}
                      >
                        更换
                      </button>
                    </div>
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm"
                      aria-label="移除配对深度图"
                      onClick={() => {
                        setDepthDataUrl('');
                        if (depthInputRef.current) depthInputRef.current.value = '';
                      }}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="md-upload-depth-card"
                    onClick={() => depthInputRef.current?.click()}
                  >
                    <Layers size={14} aria-hidden="true" />
                    <span>配对深度图</span>
                    <small>可选</small>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Right column: structured metadata form */}
          <div className="md-upload-fields">
            <label className="md-upload-field">
              <span className="md-upload-label">
                <span>
                  素材名称 <em className="md-upload-required" aria-hidden="true">*</em>
                </span>
                {name.length > 56 && <small className="tabular">{name.length}/80</small>}
              </span>
              <input
                className="input-field md-upload-input"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder={kindMeta.namePlaceholder}
                maxLength={80}
                required
              />
            </label>

            <div className="md-upload-field">
              <div className="md-upload-row-2">
                <label className="md-upload-field">
                  <span className="md-upload-label">分类</span>
                  <input
                    className="input-field md-upload-input"
                    value={category}
                    onChange={e => setCategory(e.target.value)}
                    placeholder="选择下方或自定义"
                    maxLength={48}
                  />
                </label>

                <label className="md-upload-field">
                  <span className="md-upload-label">{kindMeta.subLabel}</span>
                  <input
                    className="input-field md-upload-input"
                    value={subCategory}
                    onChange={e => setSubCategory(e.target.value)}
                    placeholder={kindMeta.subPlaceholder}
                    maxLength={48}
                  />
                </label>
              </div>

              <div className="md-upload-quick-chips" role="group" aria-label="快捷分类">
                {CATEGORY_SUGGESTIONS[kind].map(item => (
                  <button
                    key={item}
                    type="button"
                    className={`md-upload-quick-chip${category.trim() === item ? ' is-active' : ''}`}
                    onClick={() => setCategory(item)}
                  >
                    {item}
                  </button>
                ))}
              </div>
            </div>

            <div className="md-upload-field">
              <label className="md-upload-field">
                <span className="md-upload-label">
                  <span>检索标签</span>
                  <small>逗号或空格分隔</small>
                </span>
                <input
                  className="input-field md-upload-input"
                  value={tagsText}
                  onChange={e => setTagsText(e.target.value)}
                  placeholder={kindMeta.tagPlaceholder}
                />
              </label>
              {parsedTags.length > 0 && (
                <div className="md-upload-tag-preview" aria-label="已识别标签">
                  {parsedTags.slice(0, 8).map(tag => (
                    <span key={tag} className="md-upload-tag-pill">#{tag}</span>
                  ))}
                  {parsedTags.length > 8 && (
                    <span className="md-upload-tag-more">+{parsedTags.length - 8}</span>
                  )}
                </div>
              )}
            </div>

            <label className="md-upload-field">
              <span className="md-upload-label">
                <span>自动拼装提示词片段</span>
                <small>可选</small>
              </span>
              <textarea
                className="input-field md-upload-textarea"
                rows={2}
                value={promptHint}
                onChange={e => setPromptHint(e.target.value)}
                placeholder="加入合成台时自动带入的造型 / 材质 / 动作描述（支持中英文）"
                maxLength={800}
              />
            </label>

            <div className="md-upload-meta-bar">
              {!isPersonal && (
                <div className="md-upload-scope" role="group" aria-label="可见范围">
                  <button
                    type="button"
                    aria-pressed={scope === 'team'}
                    className={`md-upload-scope-btn${scope === 'team' ? ' is-active' : ''}`}
                    onClick={() => setScope('team')}
                  >
                    <Users size={13} aria-hidden="true" />
                    <span>团队共享</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={scope === 'private'}
                    className={`md-upload-scope-btn${scope === 'private' ? ' is-active' : ''}`}
                    onClick={() => setScope('private')}
                  >
                    <Lock size={13} aria-hidden="true" />
                    <span>仅自己可见</span>
                  </button>
                </div>
              )}

              <button
                type="button"
                role="switch"
                aria-checked={isNsfw}
                onClick={() => setIsNsfw(prev => !prev)}
                className={`md-upload-nsfw-toggle${isNsfw ? ' is-active' : ''}`}
                title="开启后在 SFW 安全模式下默认隐藏"
              >
                <ShieldAlert size={13} aria-hidden="true" />
                <span>敏感素材</span>
                <span className="md-upload-switch" aria-hidden="true">
                  <span className="md-upload-switch-knob" />
                </span>
              </button>
            </div>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
