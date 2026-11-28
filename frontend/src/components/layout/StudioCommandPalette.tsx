import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Brush,
  Command,
  Film,
  FolderOpen,
  Gem,
  Layers,
  Minimize2,
  Moon,
  Package,
  Pin,
  Search,
  Sparkles,
  Sun,
  UserCheck,
  Wand2,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useGenerateStore, useThemeStore } from '../../store';
import { GPT_ECOMMERCE_PRESETS } from '../workspace/gptPresets';
import { requestOpenAssetTray } from '../../services/assetTray';

interface CommandActionItem {
  id: string;
  category: '跨工坊直达' | '一键创作预设' | '全局快捷操作';
  title: string;
  subtitle: string;
  shortcut?: string;
  icon: typeof Package;
  run: () => void;
}

export function StudioCommandPalette({
  open,
  canvasEnabled,
  onClose,
  onOpenTasks,
  onOpenPrompts,
}: {
  open: boolean;
  canvasEnabled: boolean;
  onClose: () => void;
  onOpenTasks: () => void;
  onOpenPrompts: () => void;
}) {
  const navigate = useNavigate();
  const mode = useThemeStore(state => state.mode);
  const setThemeMode = useThemeStore(state => state.setMode);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [prevOpen, setPrevOpen] = useState(open);
  const inputRef = useRef<HTMLInputElement>(null);

  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setQuery('');
      setActiveIndex(0);
    }
  }

  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(id);
  }, [open]);

  const actions = useMemo<CommandActionItem[]>(() => {
    const list: CommandActionItem[] = [
      {
        id: 'go-workspace',
        category: '跨工坊直达',
        title: '前往 GPT 电商工坊',
        subtitle: '透明底免抠 PNG、高保真锁商品、16 图融合与 1–8 张批量并发',
        shortcut: 'G W',
        icon: Package,
        run: () => navigate('/workspace'),
      },
      {
        id: 'go-gemini',
        category: '跨工坊直达',
        title: '前往 Gemini 4K 创意工坊',
        subtitle: '原生 4K 无损、14 图角色融合、思考深度与多轮连续精修',
        shortcut: 'G G',
        icon: Gem,
        run: () => navigate('/gemini-studio'),
      },
      {
        id: 'go-video',
        category: '跨工坊直达',
        title: '前往 AI 视频分镜导播台',
        subtitle: 'Gemini Omni 4K / 40s 续写、AI 分镜导演、首尾帧与多图视频',
        shortcut: 'G V',
        icon: Film,
        run: () => navigate('/video'),
      },
      ...(canvasEnabled
        ? [
            {
              id: 'go-canvas',
              category: '跨工坊直达' as const,
              title: '前往 图绘灵感白板（无限画布）',
              subtitle: '画廊图文/视频自由混排、分镜便签合流与首尾帧串联',
              shortcut: 'G C',
              icon: Sparkles,
              run: () => navigate('/canvas'),
            },
          ]
        : []),
      {
        id: 'go-mask',
        category: '跨工坊直达',
        title: '前往 局部蒙版重绘',
        subtitle: '涂抹选区精准局部修改，保留其余像素 100% 原貌',
        icon: Brush,
        run: () => navigate('/mask-edit'),
      },
      {
        id: 'go-model',
        category: '跨工坊直达',
        title: '前往 商业模特设计',
        subtitle: '定制专属品牌模特资产与穿搭展示',
        icon: UserCheck,
        run: () => navigate('/model-design'),
      },
      {
        id: 'go-gallery',
        category: '跨工坊直达',
        title: '前往 作品画廊与资产库',
        subtitle: '渠道+模型联动筛选、多选送融合/生视频与打包下载',
        icon: FolderOpen,
        run: () => navigate('/gallery'),
      },
      {
        id: 'go-agent',
        category: '跨工坊直达',
        title: '前往 AI 创意策划助手',
        subtitle: '多模态对话构思卖点、生成视觉分镜并一键送视频导播台',
        shortcut: 'G A',
        icon: Bot,
        run: () => navigate('/agent'),
      },
      {
        id: 'go-compress',
        category: '跨工坊直达',
        title: '前往 电商图片瘦身压缩',
        subtitle: '淘宝/天猫/京东/独立站规格预设，浏览器本地零上传极速瘦身',
        icon: Minimize2,
        run: () => navigate('/image-compress'),
      },
      {
        id: 'preset-cutout',
        category: '一键创作预设',
        title: '新建：透明底免抠商品素材（RGBA PNG）',
        subtitle: '自动配置 GPT 透明底 + 超高画质并跳转至电商工坊',
        icon: Wand2,
        run: () => {
          const store = useGenerateStore.getState();
          const preset = GPT_ECOMMERCE_PRESETS[0];
          store.createTask('透明底免抠');
          store.setParams({
            prompt: preset.starterPrompt,
            outputBackground: 'transparent',
            outputFormat: 'png',
            outputQuality: 'high',
          });
          navigate('/workspace');
        },
      },
      {
        id: 'preset-white-studio',
        category: '一键创作预设',
        title: '新建：高保真商业白底主图',
        subtitle: '锁定商品 Logo 与材质纹理，柔光棚拍构图',
        icon: Wand2,
        run: () => {
          const store = useGenerateStore.getState();
          const preset = GPT_ECOMMERCE_PRESETS[1];
          store.createTask('高保真主图');
          store.setParams({
            prompt: preset.starterPrompt,
            outputBackground: 'opaque',
            outputInputFidelity: 'high',
          });
          navigate('/workspace');
        },
      },
      {
        id: 'open-tray',
        category: '全局快捷操作',
        title: '展开 跨工坊中转托盘',
        subtitle: '查看已暂存的商品图/场景图/视频，一键填入当前工坊或组首尾帧',
        icon: Pin,
        run: () => requestOpenAssetTray(true),
      },
      {
        id: 'open-tasks',
        category: '全局快捷操作',
        title: '打开 全站任务中心抽屉',
        subtitle: '查看正在进行的生图与生视频队列进度',
        icon: Layers,
        run: () => onOpenTasks(),
      },
      {
        id: 'open-prompts',
        category: '全局快捷操作',
        title: '打开 精选提示词库',
        subtitle: '浏览团队沉淀的高转化提示词模板',
        icon: Command,
        run: () => onOpenPrompts(),
      },
      {
        id: 'toggle-theme',
        category: '全局快捷操作',
        title: mode === 'dark' ? '切换为 矿物柔光白板模式' : '切换为 光学暗房夜间模式',
        subtitle: mode === 'dark' ? '温暖护眼浅色纸感界面，适合白底主图审片' : '深黑曜石磨砂暗房界面，凸显 4K 光影层次',
        icon: mode === 'dark' ? Sun : Moon,
        run: () => setThemeMode(mode === 'dark' ? 'light' : 'dark'),
      },
    ];
    return list;
  }, [canvasEnabled, mode, navigate, onOpenPrompts, onOpenTasks, setThemeMode]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      item =>
        item.title.toLowerCase().includes(q)
        || item.subtitle.toLowerCase().includes(q)
        || item.category.toLowerCase().includes(q),
    );
  }, [actions, query]);

  if (!open) return null;

  const execute = (item: CommandActionItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <div
      className="optical-cmd-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="全局快速指令面板"
      onClick={onClose}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        } else if (event.key === 'ArrowDown') {
          event.preventDefault();
          setActiveIndex(i => (filtered.length ? (i + 1) % filtered.length : 0));
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          setActiveIndex(i => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
        } else if (event.key === 'Enter' && filtered[activeIndex]) {
          event.preventDefault();
          execute(filtered[activeIndex]);
        }
      }}
    >
      <div className="optical-cmd-modal" onClick={event => event.stopPropagation()}>
        <div className="optical-cmd-search">
          <Search size={16} className="text-[var(--fg-subtle)] shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={event => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            placeholder="搜索工坊、一键创作预设或切换暗房主题…"
            aria-label="输入快速指令"
            className="optical-cmd-input"
          />
          <kbd className="optical-kbd">ESC</kbd>
        </div>

        <div className="optical-cmd-list" role="listbox" aria-label="可执行指令">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--fg-subtle)]">未找到匹配的指令，试试输入「4K」「免抠」「视频」或「暗房」</div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === activeIndex;
              const prevCategory = idx > 0 ? filtered[idx - 1].category : null;
              return (
                <div key={item.id}>
                  {item.category !== prevCategory && (
                    <div className="optical-cmd-group-title">{item.category}</div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={'optical-cmd-item' + (active ? ' is-active' : '')}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => execute(item)}
                  >
                    <span className="optical-cmd-icon">
                      <Icon size={15} />
                    </span>
                    <span className="min-w-0 flex-1 text-left">
                      <strong className="block truncate text-[13px] font-semibold text-[var(--fg)]">{item.title}</strong>
                      <small className="block truncate text-[11.5px] text-[var(--fg-subtle)]">{item.subtitle}</small>
                    </span>
                    {item.shortcut && <kbd className="optical-kbd">{item.shortcut}</kbd>}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <footer className="optical-cmd-footer">
          <span>↑↓ 选择指令</span>
          <span>↵ 立即执行</span>
          <span>Ctrl + B 收起/展开侧栏</span>
          <span>Ctrl + K 随时呼出</span>
        </footer>
      </div>
    </div>
  );
}
