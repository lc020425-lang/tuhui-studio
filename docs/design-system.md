# Studio UI 基础设计规范

状态：2026-09-06 独立基础组件已交付并由主流程接入壳层与正式素材页；**完整产品流程及全部浏览器验收仍未完成**。

依据：`docs/specs/product-visual-refactor-handoff.md` 的 UI/移动端要求，以及 `docs/plans/product-visual-refactor.md` 的 P1。这里只实现有明确交互语义的基础组件，不实现创作流程、权限、任务、审核或持久化。不复制 VOZEB-PRO 源码。

## 文件边界与入口

唯一入口：`frontend/src/components/studio-ui/index.ts`。

- `scope.tsx`：`StudioUiScope`。
- `controls.tsx`：`Button`、`Input`、`Textarea`。
- `select.tsx`：受控 `Select`。
- `overlays.tsx`：受控 `Dialog` / `Drawer`、`Popover`。
- `states.tsx`：`EmptyState`、`ErrorState`、`LoadingState`。
- `studio-ui.module.css`：所有 tokens 与组件样式。
- `frontend/tests/studio-ui.test.tsx`：独立交互与静态样式约束测试。

本次不改共享 hooks、旧组件、应用布局、路由、全局 CSS、依赖清单或配置。主代理负责依赖与实际页面接入。依赖版本：`@radix-ui/react-dialog@1.1.23`、`@radix-ui/react-popover@1.1.23`、`@radix-ui/react-select@2.3.7`；图标使用现有 lucide-react。

## 浅色基础与作用域

组件独立定义 `--studio-ui-*`，不引用 `--theme-*`，不使用 `:root`、`:global`、全局元素规则或 `!important`。`StudioUiScope` 是轻量 DOM 容器，不是路由、业务 store 或运行时主题服务。

| 维度 | 约定 |
| --- | --- |
| 背景 / 面板 | `#f8fafc` / `#ffffff` |
| 正文 / 辅助文字 | `#172033` / `#526176` |
| 细边框 | `1px #d6dde7` |
| 主操作 / 错误 | `#335dcc` / `#b42338` |
| 间距 | 4 / 8 / 12 / 16 / 20 / 24 / 32px |
| 圆角 | 6 / 10 / 16px |
| 字体 | 本机 Inter / Noto Sans SC / system-ui；不自动下载字体 |
| 字级 | 辅助 13px，正文/控件 14px，状态标题 16px，对话框标题 18px |
| 控件尺寸 | sm 32px，md 40px，lg 44px；高度可随长文增大 |
| 手机 | <=640px，按钮/输入/选项最小高度 44px，输入字体 16px |
| 浮层阴影 | `0 8px 28px rgb(23 32 51 / 12%)` |
| 焦点 | 2px 蓝色 outline + 2px offset；不隐藏键盘焦点 |
| 动效 | 仅真实 loading 旋转与短背景过渡；尊重 reduced-motion |

每个独立控件的根节点及每个 portal 的 content/overlay 都显式携带本地 scope class 和 `data-studio-ui`。Portal 不依赖页面父节点继承浅色字体、颜色或 tokens，因此在深色页面中也声明自己的浅色设计。原生 Input/Textarea/Select trigger 在其 scoped Field 容器内。

不要期待对某个父级 DOM 的 style token 覆盖会自动影响 body 下的 portal；本版没有动态主题桥接。需要整体调整时修改本模块 tokens 并重新验收，而不是向 globals.css 追加覆盖。

## 类型与交互约定

所有公开组件和对应 `*Props` 类型从入口导出；另导出 `SelectOption`、`FieldTextProps`。

### Button

- `variant`: `primary | secondary | ghost | danger`，默认 primary。
- `size`: `sm | md | lg | icon`，默认 md。
- `loading` 会设置 aria-busy 并真正禁用按钮，保留原文案，spinner 不参与可访问名称。
- 支持标准 button props 和 HTMLButtonElement ref；默认 `type="button"`，提交表单必须显式传 `type="submit"`。
- 图标按钮必须由调用方提供 aria-label。单独按钮不会凭空拥有保存/重试业务。

### Input / Textarea

- 标准原生输入 props/ref；支持 `label`、`description`、`error`。
- 自动生成稳定 id，也可显式指定；错误会关联 aria-invalid 与描述文本，保留已有 aria-describedby。
- 必填状态使用真实 required 属性；错误文本以 alert 暴露。
- 无视觉 label 时调用方必须提供可访问名称，例如 aria-label。
- 不做业务校验、不自动保存。className 作用于输入本身；用外层容器管理布局。

### Select

```ts
interface SelectOption {
  value: string; // 非空、唯一且稳定；空字符串保留给 placeholder
  label: string;
  disabled?: boolean;
}
```

必需：`value`、`onValueChange`、`options`、`label`。可选：`placeholder`、`description`、`error`、`id`、`name`、`disabled`、`required`、`dir`、`className`、`aria-describedby`。

这是受控组件：仅回调候选值，不替调用方更新状态。空 options 会显示“暂无可选项”并禁用触发器。禁用选项不可提交。Trigger 和 portal listbox 均有名称。浮层采用 Radix popper 定位、12px collision padding、可用高度约束和可滚动 viewport；不手写键盘选择逻辑。

调用方必须确保非空 value 对应现有选项。模型能力变化后如何清空/保留旧值属于业务层，组件不会静默替换用户参数。

### Dialog / Drawer

共同必需：`open`、`onOpenChange`、`title`、`children`。可选：`description`、`footer`、`trigger`、`closeLabel`、`className`、`initialFocusRef`、`returnFocusRef`。Dialog 另支持 `size="sm|md|lg"`。

- 必须由父级接收 onOpenChange(false) 并更新 open；Escape、关闭按钮和外部交互由真实 Radix modal primitive 处理。
- trigger 必须是单个可转发 ref/事件的按钮；本模块 Button 可直接使用。不要再嵌套另一层 button。
- 使用 Title / Description 提供可访问名称和说明；不传 description 时显式移除其 aria-describedby，避免引用不存在的说明节点。
- Radix 管理焦点锁定、Escape、外部交互和页面滚动锁定。默认恢复 trigger 焦点；无 trigger 时恢复打开前焦点，也可明确传 returnFocusRef。
- 如果传 initialFocusRef，目标应已挂载、可见、可聚焦且未禁用。程序化首次打开尤其推荐明确指定 returnFocusRef。
- Dialog 居中，最大高度为动态视口减 32px。Drawer 桌面靠右，手机底部展开；不提供虚假的可拖动手柄。
- header/footer 不参与主体滚动；body 为 min-height:0、flex 可缩小、内部纵向滚动。footer 是纯内容插槽，不默认添加保存按钮。
- 手机 Drawer 无论是否提供 footer，底部内容都预留 safe-area；页面自身底部导航避让仍由应用布局负责。
- 关闭不表示取消服务器任务，footer 回调也不会自动替代用户确认/幂等提交。

### Popover

必需：`trigger`、`content`、`label`。支持 `open` / `onOpenChange` 或 `defaultOpen`；含真实关闭按钮（默认名称“关闭浮层”）。默认非模态。

透传 Radix 定位选项：`side`、`sideOffset`、`align`、`alignOffset`、`avoidCollisions`、`collisionBoundary`、`collisionPadding`、`sticky`。默认 bottom/start、8px 偏移和 12px 避让。内容使用 Radix available-width/height 约束与内部滚动，不固定屏幕坐标。

### 状态组件

- `EmptyState`: title、可选 description/icon；只有传 `action: { label, onClick, disabled? }` 才显示操作。
- `ErrorState`: description 必需，可选 title/onRetry/retryLabel/retrying。无回调不显示重试；重试中真正禁用按钮。
- `LoadingState`: label/description，以 status + aria-busy 暴露。没有虚构百分比或成功提示。
- 权限拒绝、删除、部分成功等具体文案与数据由业务层提供；ErrorState 不应导致调用方清空已有成功结果。

## 接口示例（不是业务接入）

```tsx
import { useState } from 'react';
import { Button, Dialog, Select, StudioUiScope } from './components/studio-ui';

function ParameterExample({ onApply }: { onApply: (quality: string) => void }) {
  const [open, setOpen] = useState(false);
  const [quality, setQuality] = useState('medium');
  return (
    <StudioUiScope>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="生成参数"
        description="只修改本次设置"
        trigger={<Button variant="secondary">生成参数</Button>}
        footer={<Button onClick={() => { onApply(quality); setOpen(false); }}>应用</Button>}
      >
        <Select
          label="质量"
          value={quality}
          onValueChange={setQuality}
          options={[
            { value: 'low', label: '低' },
            { value: 'medium', label: '中' },
            { value: 'high', label: '高' },
          ]}
        />
      </Dialog>
    </StudioUiScope>
  );
}
```

该例只说明控件值如何交给真实 callback，不表示任一模型支持所有质量档。实际接入时 options 必须来自已验证的模型能力；移动参数入口可用相同 props 的 Drawer。

## 独立验证方法

仅运行 `frontend/tests/studio-ui.test.tsx`，不导入应用/业务 store/API，不启动 app 或请求外部服务。jsdom 唯一浏览器能力补丁是测试文件内的 scrollIntoView 空实现，并在结束后恢复；没有 mock Radix。

在 frontend 目录运行下列命令。先由主代理确认上述准确 Radix 版本及现有 testing-library/jsdom 可解析；本命令不安装依赖：

```powershell
node --input-type=module -e "import { createVitest } from 'vitest/node'; const ctx = await createVitest('test', { config: false, watch: false, environment: 'jsdom', setupFiles: ['./tests/setup.ts'], clearMocks: true, restoreMocks: true, cache: false, css: true }, { configFile: false, envDir: false, server: { watch: null }, esbuild: { jsx: 'automatic' } }); try { const result = await ctx.start(['tests/studio-ui.test.tsx']); if (result.unhandledErrors.length || result.testModules.length !== 1 || result.testModules.some(m => m.state() !== 'passed')) process.exitCode = 1; } finally { await ctx.close(); }"
```

此调用禁用项目配置、环境文件加载及测试缓存，并实际处理 CSS modules。它不需要修改 package、lock 或 Vitest/Vite 配置。

本次验证记录：

- RED：先写交互测试；缺少 studio-ui 导致模块导入失败。
- 后续定位：真实 Radix Select 需要 jsdom 缺少的 scrollIntoView；仅补测试环境。
- 新增回归先失败：Select listbox 缺少名称、无 footer 的手机 Drawer 缺少底部 safe-area；修复后通过。
- 独立 createVitest 运行：21/21 测试通过，退出码 0，包含真实选择、关闭/Escape、父级受控值、焦点恢复、嵌套浮层、loading/disabled 和回调。
- TypeScript API 对入口、测试及 vite-env 声明进行 noEmit 严格检查：0 diagnostics。
- 初次常规 startVitest 预检查曾发现仓库根 package.json 带 UTF-8 BOM（ERR_INVALID_PACKAGE_CONFIG）。2026-09-06 主代理已修正编码；复查 BOM=False，随后通过 startVitest 正常启动流程、使用现有 vitest.config.ts 再跑限定组件测试：21/21 通过，退出码 0，无缺少 jsdom 的误报。该次复验仅关闭环境文件加载/文件监听/缓存，没有改动依赖或配置文件；未运行全项目测试或构建。

## 集成风险与主代理验收项

1. 不直接批量替换旧画布、图库、管理页的 class 或共享 Dialog。新模块没有修复既有 studio.css/globals.css 污染。
2. 预留层级为 overlay 200、dialog 201、popover 210、select 220。混用旧浮层、从 Popover 再打开独立 Dialog 的层级仍须浏览器检查；建议先关闭来源 Popover。
3. 不给没有路由、后端契约或真实回调的业务提供“看起来可用”的按钮。基础控件 loading 只反映调用方传入状态，不是任务恢复/防重机制。
4. 浏览器必须验收桌面/笔记本/手机：长标题与模型名、内容/页脚滚动、Tab 焦点循环、深色宿主下 portal 浅色、边缘翻转与避让、软键盘、安全区和旧页面回归。
5. jsdom 交互和 CSS 静态约束测试不证明真实像素布局、滚动尺寸、碰撞效果或完整业务可用。本次未运行浏览器、服务、模型、Docker、WSL 或生产操作。

### 可重复的限定范围类型检查

同样在 frontend 目录运行。该命令只把新组件入口、对应测试和现有 Vite 类型声明作为根文件，不检查业务页面，不写 tsbuildinfo 或构建产物。Node types 仅用于测试文件读取本模块 CSS 静态约束。

```powershell
node --input-type=module -e "import ts from 'typescript'; const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile); const parsed = ts.convertCompilerOptionsFromJson(config.config.compilerOptions, process.cwd()); const program = ts.createProgram(['src/components/studio-ui/index.ts', 'tests/studio-ui.test.tsx', 'src/vite-env.d.ts'], { ...parsed.options, noEmit: true, incremental: false, composite: false, types: ['node', 'vitest/globals', '@testing-library/jest-dom'] }); const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)]; console.log(ts.formatDiagnosticsWithColorAndContext(diagnostics, { getCurrentDirectory: () => process.cwd(), getCanonicalFileName: p => p, getNewLine: () => '\n' }) || 'Studio UI scoped typecheck: 0 diagnostics'); process.exitCode = diagnostics.length ? 1 : 0;"
```