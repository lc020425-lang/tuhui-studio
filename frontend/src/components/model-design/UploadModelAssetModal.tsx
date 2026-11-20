import { useRef, useState } from 'react';
import { ImagePlus, LoaderCircle, Upload } from 'lucide-react';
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
  const [depthDataUrl, setDepthDataUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const primaryInputRef = useRef<HTMLInputElement>(null);
  const depthInputRef = useRef<HTMLInputElement>(null);

  const handlePickPrimary = async (file: File | undefined) => {
    if (!file) return;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setImageDataUrl(dataUrl);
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

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!name.trim()) {
      toast.error('请填写素材名称');
      return;
    }
    const tags = tagsText
      .split(/[,，、\s]+/)
      .map(s => s.trim())
      .filter(Boolean)
      .slice(0, 16);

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
    >
      <p className="mb-3 mt-0 text-xs text-[var(--fg-subtle)]">
        持久化保存在本地存储中，可随时复用于模特设计配方，商业归属清晰可控。
      </p>
      <form onSubmit={handleSubmit} className="space-y-4">
        {!editingAsset && (
          <div className="grid grid-cols-4 gap-2" role="group" aria-label="素材类型">
            {(Object.keys(ASSET_KIND_LABELS) as ModelAssetKind[]).map(option => (
              <button
                key={option}
                type="button"
                onClick={() => {
                  setKind(option);
                  setCategory(CATEGORY_SUGGESTIONS[option][0] || '');
                }}
                className={`md-pass-option${kind === option ? ' is-active' : ''}`}
              >
                {ASSET_KIND_LABELS[option]}
              </button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[150px_minmax(0,1fr)]">
          <div className="flex flex-col gap-2">
            <div className="md-slot-media rounded-xl border border-[var(--line)]">
              {previewSrc ? (
                <img src={previewSrc} alt="素材预览" />
              ) : (
                <button
                  type="button"
                  onClick={() => primaryInputRef.current?.click()}
                  className="md-slot-empty cursor-pointer border-0 bg-transparent"
                >
                  <ImagePlus size={22} />
                  <span className="text-xs">点击上传主图</span>
                </button>
              )}
            </div>
            {!editingAsset && !fromGeneration && (
              <>
                <input
                  ref={primaryInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={e => void handlePickPrimary(e.target.files?.[0])}
                />
                <button
                  type="button"
                  className="btn-ghost btn-sm w-full"
                  onClick={() => primaryInputRef.current?.click()}
                >
                  <Upload size={13} />
                  <span>{imageDataUrl ? '更换主图' : '选择主图'}</span>
                </button>
              </>
            )}
            {!editingAsset && kind === 'pose' && (
              <>
                <input
                  ref={depthInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={e => void handlePickDepth(e.target.files?.[0])}
                />
                <button
                  type="button"
                  className="btn-quiet btn-sm w-full"
                  onClick={() => depthInputRef.current?.click()}
                >
                  <span>{depthDataUrl ? '已选配对深度图' : '+ 可选配对深度图'}</span>
                </button>
              </>
            )}
          </div>

          <div className="space-y-3">
            <label className="block">
              <span className="md-param-label mb-1 block">素材名称 *</span>
              <input
                className="input-field w-full"
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="例如：韩系清爽女模 / 春季米白风衣 / 手持水杯站姿"
                maxLength={80}
                required
              />
            </label>

            <div className="grid grid-cols-2 gap-2.5">
              <label className="block">
                <span className="md-param-label mb-1 block">分类</span>
                <input
                  className="input-field w-full"
                  list="md-asset-category-list"
                  value={category}
                  onChange={e => setCategory(e.target.value)}
                  placeholder="如：春季穿搭 / 站姿"
                  maxLength={48}
                />
                <datalist id="md-asset-category-list">
                  {CATEGORY_SUGGESTIONS[kind].map(item => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
              </label>

              <label className="block">
                <span className="md-param-label mb-1 block">
                  {kind === 'portrait' ? '发长/风格' : kind === 'costume' ? '现实/二次元' : '补充分组'}
                </span>
                <input
                  className="input-field w-full"
                  value={subCategory}
                  onChange={e => setSubCategory(e.target.value)}
                  placeholder={kind === 'portrait' ? '如：长发' : kind === 'costume' ? '现实' : '可选'}
                  maxLength={48}
                />
              </label>
            </div>

            <label className="block">
              <span className="md-param-label mb-1 block">检索标签（逗号分隔）</span>
              <input
                className="input-field w-full"
                value={tagsText}
                onChange={e => setTagsText(e.target.value)}
                placeholder="例如：白底主图, 商务, 针织, 浅色系"
              />
            </label>

            <label className="block">
              <span className="md-param-label mb-1 block">自动拼装提示词片段（可选）</span>
              <textarea
                className="input-field w-full"
                rows={2}
                value={promptHint}
                onChange={e => setPromptHint(e.target.value)}
                placeholder="加入合成台时自动带入的造型/材质/动作描述（支持中英文）"
                maxLength={800}
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              {!isPersonal && (
                <div className="inline-flex items-center gap-3 text-xs text-[var(--fg-muted)]">
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="radio"
                      name="asset-scope"
                      checked={scope === 'team'}
                      onChange={() => setScope('team')}
                    />
                    <span>团队共享</span>
                  </label>
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input
                      type="radio"
                      name="asset-scope"
                      checked={scope === 'private'}
                      onChange={() => setScope('private')}
                    />
                    <span>仅自己可见</span>
                  </label>
                </div>
              )}

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--fg-muted)]">
                <input
                  type="checkbox"
                  checked={isNsfw}
                  onChange={e => setIsNsfw(e.target.checked)}
                />
                <span>标记为敏感素材（SFW 默认隐藏）</span>
              </label>
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--line)] pt-3">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>
            取消
          </button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? <LoaderCircle size={15} className="animate-spin" /> : null}
            <span>{editingAsset ? '保存修改' : '确认收录'}</span>
          </button>
        </div>
      </form>
    </Dialog>
  );
}
