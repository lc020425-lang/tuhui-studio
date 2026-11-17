# TUHUI 前后端模块化架构与迁移蓝图

日期：2026-11-17
状态：设计基线；本文的目标结构、接口示例和阶段门禁不代表已实现或已通过测试。
配套操作流程：[MODULAR_REFACTOR_RUNBOOK.md](./MODULAR_REFACTOR_RUNBOOK.md)。

## 1. 已确认范围与取舍

本轮覆盖四项：业务模块注册与模板、前端 API/Store/大组件解耦、后端路由与配置服务拆分、AI 供应商注册与执行管线整理。采用**模块化单体 + 构建时显式注册**，保留 backend/frontend 独立构建以及现有 React、Express、Prisma、BullMQ、PostgreSQL、Redis、Docker 部署。

不引入微服务、第二套身份系统、运行时下载执行插件或新的前端框架；不默认新增生产依赖。不恢复历史移除功能，不把音频、3D、多租户作为本次实现需求。业务模块与 AI 渠道是两种独立扩展点，而不是同一种万能插件。

“插件化”指可信仓库代码在构建时显式导入，启动时验证声明；不是热安装市场插件。新增普通页面应只需模块目录和组合入口登记；新增权限、数据表、任务种类或协议，仍需对应契约、迁移与测试，不能承诺只新增目录即可完成所有功能。

## 2. 现状核验与修正

当前分析对象为 `E:/tuhui` 工作目录；源码与 `127.0.0.1:3001` 镜像未建立可验证的一一对应关系。根目录未发现 Git 仓库，不能直接依赖 git checkout 回滚。

| 当前事实 | 设计处理 |
|---|---|
| `backend/src/services/aiProviders/index.ts` 已有五种内置供应商注册及别名归一化 | 扩展既有注册表，不创建第二份供应商真相 |
| `backend/src/modules/catalog/catalog.service.ts` 已聚合模型能力 | 复用目录查询，补齐能力声明与验证语义 |
| `backend/src/modules/tasks/` 与 `frontend/src/features/tasks/` 已存在 | 迁移/增强现有任务中心，不另建一套 |
| `backend/src/modules/video/videoSubmission.service.ts` 已包含幂等参数冲突、额度事务、受理 CAS | 提取视频编排时保留这些不变量，不套用旧报告的“尚无幂等”结论 |
| `frontend/src/features/studio/` 已有模型、参考图、轮询运行逻辑 | 优先复用，再决定是否迁移目录 |
| 路由、导航、标题和默认落点分散于 App、AppLayout、userPermissions | 建立前端声明的单一来源，但不混同导航可见性和访问权限 |
| API 与 Store 聚合文件较大，后台/视频界面职责混合 | 按业务变化原因拆分，不按行数机械切割 |
| `backend/src/app.ts` 存在维护恢复入口、提前解析器、混合权限路由和受保护媒体 | 壳层保留固定执行顺序，普通注册器不接管安全例外 |

旧方案与交付报告仅作历史输入。本文不把过去的测试数字、功能缺失判断或部署成功描述当成本次证据。

## 3. 目标结构与依赖规则

```text
backend/src/
  app.ts / server.ts / worker.ts       # 组合根、生命周期
  core/modules/                       # 声明校验、固定阶段挂载
  modules/
    auth/                             # 用户与管理员身份，保持独立语义
    generation/                       # 图片受理、配额编排、执行
    agent/                            # 后续从现有 services/agent 渐进迁入
    video/                            # 视频受理、状态查询与归档
    assets/                           # 画廊、访问、保留、存储
    providers/                        # 配置、密钥、目录、能力管理
    admin/                            # 账号、站点、运营各子域
    tasks/ catalog/ monitor/ updates/ # 复用现有模块
  providers/                          # 协议 Adapter、注册入口
  routes/ services/                    # 迁移期兼容入口，不一次搬空
frontend/src/
  core/modules/                       # 声明类型、纯选择器、校验
  core/http/                          # 共享传输与错误处理
  modules/
    workspace/ agent/ mask/ video/ gallery/
    auth/ admin/ providers/
      manifest.ts                     # 可选；纯 API 模块不需页面声明
      api.ts / contracts.ts / state/   # 按真实职责创建
      pages/ components/              # 按需而非强制目录齐全
  modules.ts                          # 显式组合清单
  features/tasks/ features/studio/     # 迁移期继续复用
  api/index.ts / store/index.ts        # 旧调用兼容导出
```

依赖方向：组合根 → 模块公开 Interface → 模块内部 Implementation → 既有基础设施。`core` 不导入业务模块；模块间只导入公开入口或精确的公开类型文件，不访问另一模块内部 Store/Prisma 查询。聚合 barrel 仅供旧调用者使用，模块内部不得反向依赖旧 barrel。

Module 的价值是用小 Interface 隐藏状态转换、错误处理和一致性规则。不要为每个 SQL 或每个按钮强制建立 controller/service/repository 三层空转。已有稳定模块可以原地保留；新增抽象必须解释哪些调用者因此不用再了解内部复杂度。

## 4. 前端模块声明

### 4.1 声明与装配

声明包含稳定 id、页面路径、懒加载入口、标题、布局类别、访问要求、导航元数据和默认落点优先级。路由、桌面/移动导航、页面标题、登录后落点由同一声明集合派生。

建议形状（设计示例，非现有接口）：

```ts
type AccessPolicy =
  | { session: 'public' }
  | { session: 'user'; permission?: UserPermission }
  | { session: 'admin' }
  | { session: 'user-and-admin' };

interface FeatureManifest {
  id: string;
  path: string;
  title: string;
  access: AccessPolicy;
  layout: 'application' | 'admin' | 'standalone';
  load: () => Promise<{ default: React.ComponentType }>;
  nav?: {
    group: 'core' | 'utility';
    order: number;
    mobileOrder?: number;
    visibleWhen?: 'canvas-enabled';
  };
  defaultOrder?: number;
}
```

实际代码可以分开纯元数据和 React 懒加载映射，避免默认落点选择器导入页面/Store 形成循环。声明不执行网络请求、创建计时器或读取密钥。模块 id、路径重复、未知权限、非法默认目标应在测试/启动验证时失败。

### 4.2 兼容规则

- 保留 UserRoute、AdminRoute、PermissionRoute 以及嵌入式管理员双会话语义；不能把所有页面归成普通 user/admin 二选一。
- `/workspace`、`/agent`、`/mask-edit`、`/video`、`/canvas` 仍使用现有 workspace 权限；画廊仍使用 gallery 权限。
- `/product-suite`、`/admin/login`、`/admin-embedded` 的重定向行为不变；通配回退不顺带重设计。
- 当前 canvas 的开关影响导航，不等同于后端禁用或路由禁用。本轮保留行为；如需全面关闭，应另加服务端策略和负向测试。
- 默认落点保持现有顺序：权限未加载 → no-access；有工作台权限 → workspace；否则有画廊权限 → gallery；其余 → image-compress。不能因为导航中 Agent 排第一就改变默认落点。
- 保留个人版画廊标题、移动端主导航顺序、主题、页面工具栏与任务抽屉位置。

### 4.3 API、状态与页面拆分

1. 提取 HTTP client，不修改已有同步凭据捕获、管理员路径识别、401 对请求原凭据的比对行为。Agent SSE 继续使用既有 fetch 通道，不强制转 Axios。
2. API 按 auth、generation、gallery、providers、video、admin、runtime 分组，旧 `api/index.ts` 继续兼容导出；现有 catalog/monitor/tasks 文件优先复用。
3. auth state 先独立，HTTP client 仅依赖稳定会话读取入口；类型从纯 contracts 文件导入，避免 `api → store → api` 运行时环。
4. 保留 `ai-draw-user` version 2、`ai-draw-admin` 等持久化格式、账号隔离键和登录切换清理。若改变格式，必须有历史 fixture 迁移测试。
5. AccountsTab 按用户列表/编辑/分组/额度操作拆；SettingsTab 按站点设置域拆；VersionUpdateModal 按更新状态模型、操作控制和呈现拆。不要复制更新状态机。
6. VideoPage 将表单参数、提交/轮询恢复、结果展示分开；工作台复用已有 studio hooks，统一轮询机制但不统一不同任务的业务终态。

## 5. 后端模块注册与安全顺序

### 5.1 不改变的壳层顺序

必须从 `backend/src/app.ts` 的实际行为建立测试基线，再迁移：

1. trust proxy、CORS。
2. 维护期间可用的受保护更新/恢复入口（含 8kb 专用解析器）。
3. maintenanceGate 与 maintenance-status。
4. 既有压缩策略。
5. 已鉴权的大体积 JSON 预解析与附件专用路由。
6. 默认 JSON/urlencoded 64kb、参数数量限制和 requestLogger。
7. 受保护媒体、health/runtime。
8. 普通业务路由。
9. `/api` 404 → 前端静态资源/SPA 回退 → errorHandler。

注册器不能通过一个任意数字 order 绕过维护或媒体授权。恢复入口和附件特殊协议先留在组合根；普通模块只在受控阶段注册。

### 5.2 路由注册策略

建议先支持两个清单：`bodyPolicies`（路径级预解析）与 `mounts`（普通路由）。保留现有路由内部鉴权。混合公有/用户/管理员端点的 config、prompt-library 等不得加一个模块级 user guard 破坏原语义。

设计示例：

```ts
interface BackendModule {
  id: string;
  mounts: ReadonlyArray<{
    path: string;
    createRouter: () => Router;
    security: 'router-owned'; // 第一阶段明确由既有 Router 负责
  }>;
  bodyPolicies?: ReadonlyArray<{
    path: string;
    session: 'user' | 'admin';
    jsonLimit: '4mb' | '8mb' | '16mb' | '24mb' | '32mb' | '40mb';
  }>;
}
```

新模块应明确端点级授权；后续可以支持统一模块级策略，但必须移除重复鉴权并证明错误码/调用次数一致。定义 router-owned 并不免除鉴权审计。

校验重复 id、重复 mount、冲突 parser，以及前缀遮蔽。Express 嵌套路由不能只比较字符串相等：`/api/admin` 与 `/api/admin/skills` 的先后、内部 catch-all、动态路径冲突必须有路由实测。不得按字母自动重排现有 mounts。

保留大请求限制：generate 24mb、videos/images 8mb、prompt/img2img 16mb、prompt/product-suite 40mb、admin/product-suite-presets 32mb、admin/skills 4mb。大 body 在解析前校验对应身份；新路径不得默认继承整个模块的最大额度。

### 5.3 业务模块迁移

| 来源 | 目标职责 | 保留项 |
|---|---|---|
| routes/admin.ts | accounts/groups、site settings、operations、feedback；复用 logs/storage/monitor | 原路径、管理员鉴权、事务及审计 |
| routes/config.ts | 公共目录、供应商配置、语言模型配置、能力探测 | 公共读取与管理员写入分离；密钥保持/清空语义 |
| routes/video.ts | HTTP 校验、提交编排、查询/落盘 | existing videoSubmission、未知受理、一次退款 |
| generationRunner.ts | 请求准备、渠道解析、执行、归档 | 旧 jobPayload、attempt/version、历史会话兼容 |
| services/visionPrompt.ts | 业务提示词策略与协议调用分离 | 当前提示词输出/降级行为 fixture |

Prisma 事务由业务操作拥有，不能因提取 repository 而把“预占额度 + 创建任务”分成两次提交。模块返回可辨别业务结果；HTTP 层负责映射现有响应格式。

## 6. AI 渠道扩展设计

### 6.1 分离三个概念

- **供应商配置**：平台中某个渠道实例、base URL、代理、加密凭据与模型列表。
- **协议 Adapter**：OpenAI Images、Responses、Gemini、视频协议等编码/解析实现。
- **模型能力**：某渠道下某模型实际支持的输入、输出与限制，不能只凭供应商名推断。

从现有 AIProvider、custom protocol 列表、Agent provider-adapters 和视频调用提取注册信息，保持一个权威协议清单；不要让新 providers/ 与旧 aiProviders/ 各自拥有可变注册表。

### 6.2 分模态 Interface，拒绝万能 generate

图片继续以现有 GenerateOptions/GenerateResult 为兼容适配层；语言保留增量/活动/来源/终态事件；视频使用 submit/query，取消仅在明确支持时暴露。注册器负责选择 Adapter，不负责事务、退款或媒体生命周期。

视频受理结果应区分 accepted、rejected、unknown；网络断开不自动等价 rejected。语言流中公开摘要可作为事件，不能伪造模型隐藏思考。Provider 不直接访问 Prisma、扣额度或修改用户任务。

能力描述须区分 configured/verified/unsupported/unknown，并记录验证时间及配置指纹；模型列表拉取成功不等于生成、搜索、取消均可用。更换协议、模型或关键配置后旧验证证据应失效。能力检查在服务端执行，前端仅用于提示和可选项。

### 6.3 不可破坏的不变量

- 任务先持久化，队列仅为调度；PostgreSQL 是状态真相。
- 图片同 jobId、用户幂等键与请求指纹语义保持；相同键异参不能静默复用。
- 未知受理不能自动重发收费请求或提前退款；按现有对账路径恢复。
- Agent 文本终态与图片子任务终态独立；SSE 断连不等于取消业务。
- 媒体授权、私有 token、保留策略不能因输出归一化被省略。
- 并发限额区分 Redis 全局和进程内，不把“统一注册”误称为分布式限流。
- 日配额归属与失败退款日期保持，重试不能重复扣减或重复退款。

## 7. 契约治理与扩展任务

用户选择保留独立构建，本期不建立跨 rootDir 的 TS shared 包。后端公共 DTO 为权威契约，前端本地 contracts 保留最小副本，通过可版本化的请求/响应 fixture 和对称验证约束一致性。仅 TypeScript 类型检查不能验证运行时 JSON。

阶段一保留旧 `{ error }` 与 HTTP 状态码，新增 errorCode/traceId 只做兼容扩展且需要脱敏。不得借重构统一所有接口响应封套。

未来若复制成本仍高，再评估从权威 schema 生成双端本地类型；生成步骤必须可重复并在 CI 检查漂移。此项不作为本轮共享包迁移的隐含授权。

任务中心继续是聚合读模型。新增 task kind 必须同时定义：拥有者作用域、rawStatus 映射、阶段/修订号、稳定游标、详情读取、源页面跳转、参数脱敏、取消能力、资产关联及重启恢复。只注册一个 kind 字符串不能自动完成这些行为。不重写所有旧数据库状态枚举。

## 8. 分阶段迁移与验收

| 阶段 | 交付 | 通过条件 | 退出/回退点 |
|---|---|---|---|
| P0 基线 | 源码快照与校验、当前路由/权限/构建/测试记录 | 可恢复；现有失败被逐项记录；无真实服务写入 | 尚无业务代码修改 |
| P1 前端注册试点 | 元数据、选择器、现有导航/标题/默认落点消费；再装配路由 | 路由与权限矩阵、个人版、移动端、懒加载均等价 | 恢复本阶段源码快照 |
| P2 后端注册 | 普通 mounts 与预解析声明；安全例外留壳层 | 401/403/404、body 边界、维护恢复、媒体授权通过 | 旧 app 组合路径可恢复 |
| P3 前端领域迁移 | client、领域 API、auth/theme/业务 state，旧导出兼容 | 账号切换/401/SSE/持久化/回读测试通过 | 不更改存储格式，按子批次回退 |
| P4 后端领域迁移 | admin/config/video 分批提取 | HTTP 契约、原子预占、未知受理、密钥测试通过 | 每次仅一个子域，拒绝双写 |
| P5 Provider 演进 | 单一注册来源、模态 Adapter、能力校验与管线拆分 | 离线协议/失败/重试矩阵通过，无额外上游 POST | 一次只替换一个协议路径 |
| P6 页面与扩展规范 | 后台/视频/工作台解耦、模块模板和依赖检查 | 新模块样例可安装/移除；现有回归通过 | 示例不进生产导航 |
| P7 发布候选 | 全量验证、隔离构建部署、发布与回退报告 | 恢复演练、迁移兼容、登录/私有媒体/任务恢复验收 | 正式发布单独批准后执行 |

P0 → P1 → P2 → P3 → P4 → P5 → P6 → P7 串行推进；每个大阶段允许拆成可独立验收的小批次。任何新失败均停止扩面，先诊断。旧失败也不能冒充全绿；相关路径存在旧失败时须先处理或形成明确阻断项。

测试重点不是“文件变短”，而是：调用者少了解内部机制、新模块改动更集中、现有行为可证明保持、故障可以定位和恢复。

## 9. 新模块开发清单

1. 定义模块用途、公开 Interface、错误与授权语义，确认可复用的现有任务/资产能力。
2. 在模块目录新增页面/调用/状态，登记显式组合清单；不修改 core 来添加业务分支。
3. 服务端先补验证与授权测试，再增加 Router/业务操作；需要数据库变化时独立做 expand 迁移。
4. 若需 AI 调用，复用已注册协议；仅协议真的不同才加 Adapter，不因渠道名称不同复制协议实现。
5. 若需异步任务，补齐第 7 节任务 read model 与恢复规则；长任务不要依赖浏览器生命周期。
6. 提供正常、无权限、跨账号、超限、重复请求、故障恢复 fixture。
7. 验证可禁用导航而不破坏旧数据读取；真实停用须服务端拒绝新提交、保留必要的历史查看/清理。

## 10. 完成判据与非目标

完成需要四项改造各有落地清单、自动化证据与回退路径；不能以创建 core/modules 目录宣称全量完成。目录迁移不是数据库迁移，不默认改生产数据。上线与真实收费供应商验证是独立授权动作。

本蓝图设计已覆盖全范围；实施状态以操作记录为准。尚未做容量压测、线上回归或新增模块真实业务开发，不承诺未经验证的性能提升或工期。
