> 2026-10-25 框架更新：本文件后续段落包含 WorkBuddy 首版设计与验证历史。当前框架、API 兼容性和恢复规则以 AGENT_RUNTIME.md 为准。

# Agent 模块（对话 + 自动生图编排）增量架构设计

> 版本：v1 · 2026-10-25
> 范围：在现有「图绘 TUHUI」平台上**增量**接入 Agent 模块（侧栏新入口）。
> 前置条件：`AgentChatSession` / `AgentChatMessage` / `AgentChatImage` 三张表已迁移完成，**本设计不修改 Prisma schema**。
> 已核实代码基线：`backend/src`（app.ts / routes/imageChat.ts / services/imageChat.ts / services/generation.ts / services/generationRunner.ts / services/languageClient.ts / services/languageModelConfig.ts / services/languageFailover.ts / services/imageAccess.ts / services/imageModelCatalog.ts / services/imageLifecycle.ts / middleware/*）、`frontend/src`（api/index.ts / store/index.ts / App.tsx / components/layout/AppLayout.tsx / pages/ImageChatPage.tsx）。

---

## 1. 实现方案总述

### 1.1 一句话形态

一个**单轮闭环的对话式生图 Agent**：用户说一句话 → 语言模型（后台已配置的语言模型）理解意图并输出「回复正文 + 要画的图（0~4 张，每张独立 prompt）」→ 服务端逐张调用**现有** `generateImage()` 入队 → 轮询 `GeneratedImage` 状态 → 通过 SSE 把文字与图片推给前端 → 结果入库，刷新页面可复原。

**不做**：批量套图工作流、画布、知识库/RAG、频道、日历、笔记、多租户、多 Agent 协作。

### 1.2 SSE 策略：为什么选「先拿到完整回复，再分块推」（方案 b）

现状核实：`requestLanguageChat()`（`services/languageClient.ts:278`）**只返回完整结果**，内部按 4 种协议（`openai-messages` / `openai-completions` / `anthropic-messages` / `google-gemini`）构造请求，并在 jsonMode 失败时自动重试；`requestLanguageChatWithFailover()`（`services/languageFailover.ts:22`）在其上做多渠道路由与健康记录。**没有任何流式契约**。

| 方案 | 做法 | 风险 | 结论 |
| --- | --- | --- | --- |
| (a) 直连上游透传 SSE | 为 4 种协议各写一版 stream 解析，绕过 `requestLanguageChat` | 要重写 4 套 SSE 解析 + 与 `languageFailover` 的「渠道失败才切换」逻辑冲突（流已开始时无法回滚重试）；jsonMode 降级重试机制失效；`compression` 中间件会缓冲 | ❌ P0 不做 |
| **(b) 完整回复 → 服务端分块** | 调 `requestLanguageChatWithFailover` 拿到 `content`，由 SSE 层按 8~20 字符一块、18ms 间隔推送 `delta` | 首字延迟 = 模型整体耗时（几百 token，通常 1~3s）；**打字机效果真实存在** | ✅ **采用** |

**决策理由**：

1. 本模块的语言模型只做「意图理解 + 写 4 条图片 prompt」，输出短（≤1600 token），整体耗时 1~3s；而真正的等待是生图（30~90s）。首字延迟不构成体验瓶颈。
2. 保留 `jsonMode` 自动降级重试与多渠道路由故障切换——这两个能力如果走方案 (a) 会全部失效。
3. SSE 传输层与语言模型适配层**解耦**：`agentChatRun.ts` 通过 `emit()` 回调吐事件，将来若要真流式，只需在 `agentChatRun.ts` 里把「一次 `requestLanguageChatWithFailover`」替换成「带 `onDelta` 的 stream 调用」，路由/前端/事件协议零改动。**这个扩展点必须在代码里留出注释。**

**诚实记录的限制**：`delta` 是回放分块，不是上游 token 流；若模型耗时 >90s（`timeoutMs`）会走 `error` 分支。

### 1.3 生图编排：工具调用怎么表达

不改 Prompt 之外的黑盒，用 **JSON 结构化输出**表达工具调用（`jsonMode: true`，模型不支持时 `requestLanguageChat` 自动降级为纯文本，此时按「无图」处理）。这是唯一在 4 种协议上都能稳定工作的"工具调用"，且不引入 function-calling 协议兼容问题。

模型输出契约（写进 system prompt）：

```json
{
  "reply": "给用户看的回复正文（可含 Markdown，正文里不要写图片链接）",
  "generate": {
    "images": [
      { "prompt": "可直接用于绘图模型的完整中文 prompt", "aspectRatio": "1:1" }
    ]
  }
}
```

- `generate` 省略或 `images: []` → 纯文字回答，不生图。
- `aspectRatio` 只能是 §1.3 下文 `allowedRatios` 里的值（即所选绘图模型真正启用的比例），非法则回落到本轮请求的 `aspectRatio`。
- **只能选 `textToImage === true` 的绘图模型**：`generateImage()` 走 ratio 模式时会 `validateImageProviderMode(route, { hasSourceImage:false, ... })`，只支持 img2img 的模型会直接 400（`generationRunner.ts` 的 `routeSupportsImageMode` / `validateImageProviderMode`）。`listAgentModels().imageModels` 必须按 `loadImageToolModels().models.filter(m => m.textToImage)` 过滤，**不能让用户选到只能改图的模型**。
- **比例必须逐张贴合所选绘图模型**：`generateImage()` 内部 `resolveImageModelPreset` 对未启用的比例会抛 `HttpError(400, 'Aspect ratio X is not enabled for provider/model')`（`imageModelPresets.ts:236`）。因此编排层提交前**必须**按 `loadImageToolModels().models[].ratios` 做一次兜底换算：
  ```
  coerceAspectRatio(requested, supportedRatios, fallbackRatios):
    1. requested ∈ supportedRatios            → requested
    2. 请求级 aspectRatio ∈ supportedRatios   → 请求级
    3. '1:1' ∈ supportedRatios                → '1:1'
    4. supportedRatios[0]
  ```
  这一步在 `prepareTurn` 里算好后放进 `AgentTurnPlan.allowedRatios`，`parseAgentPlan` 用 `allowedRatios` 而不是全量枚举做校验。**否则用户选了个只支持两种比例的模型，模型回 `9:16` 就整轮 400。**
- 解析用**容错**策略：`JSON.parse` 失败 → 花括号扫描抽取第一个平衡的 `{...}` → 仍失败 → 整段文本当 `reply`、0 张图（**绝不因为解析失败而让整轮失败**）。

**一轮最多出几张**：`AGENT_MAX_IMAGES_PER_TURN = 4`（硬上限，超出直接截断）。理由：单用户日额度由 `reserveGenerationSlot` 控制（默认 50），一轮 4 张既够表达"主图+场景+细节"，又不至于一句话烧掉整日额度。

**每会话每小时图片预算**：`AGENT_MAX_IMAGES_PER_HOUR_PER_SESSION = 12`（按 `AgentChatImage` 最近 1 小时行数统计）。这是弥补"`generateImage()` 内部不走 `generateRateLimit` 路由级限流"的缺口。

**提交失败与额度**（关键：不自己写回滚逻辑）：

| 情况 | 处理 |
| --- | --- |
| `generateImage()` 抛 429（全站/个人额度用完） | 立即停止提交剩余图片，剩余 `AgentChatImage` 标 `failed` + `error='额度不足，未提交'`；`error` 事件 `code='quota_exhausted'`；已提交的照常等结果 |
| `generateImage()` 抛 503（队列/worker 不可用） | 同 429，`code='queue_unavailable'` |
| `generateImage()` 抛其他 4xx/5xx（模型不可用等） | 该张标 `failed`，**继续提交下一张**（不同 prompt 可能命中不同渠道） |
| 已提交的生成任务失败 | **不写任何补偿代码**：worker 的 `failGeneration()`（`services/generation.ts:45`）已在事务里退还额度并记录 `recordGenerationFailure`。Agent 只轮询读结果 |
| 用户取消 | 停止轮询与后续提交；**已提交的任务无法取消**（队列无 cancel 接口），会正常跑完并留在图库。诚实告知前端 |

### 1.4 图片生命周期：必须显式保活（重要发现）

`generationRunner` 只在 `request.chatTurnId` 存在时才把结果置 `lifecycle='kept'`（`generationRunner.ts:578`）。Agent 的图没有 `chatTurnId`（不能传，会触发 Gemini 多轮回放逻辑），所以默认 `lifecycle='active'`，会被 `cleanupWasteImages()` 在完成 5 分钟后清掉（`WASTE_IMAGE_MIN_AGE_MS`）。

**因此 Agent 编排层必须做两件事**（复用现有 `setImagesKept(userId, ids, true)`，不改生图代码）：

1. 轮询发现某张图变为 `completed` 时，立刻 `setImagesKept(userId, [generationId], true)`；
2. `GET /sessions/:id` 读取会话时做自愈扫描：对 `status='completed'` 且 `generation.lifecycle === 'active'` 的 `AgentChatImage` 再补一次 `setImagesKept`（覆盖"API 进程在轮询前重启"的窗口）。

### 1.5 上下文截断

后台语言模型有 token 上限，且不同渠道上限不同。**不引入 tokenizer 依赖**，用字符预算（中文 1 字≈1 token，留足余量）：

- `AGENT_HISTORY_CHAR_BUDGET = 12000`：历史消息正文总预算。
- 组装顺序：`[system]` → `[首条 user（需求锚点，截 1000 字）]` → `[最近消息倒序取，直到预算用尽]` → `[当前 user]`。
- 保底：**最近 6 条消息无条件保留**（即使超预算）。
- 被丢弃的中间区间插入一条 `assistant` 占位：`（此处省略 N 轮历史）`。
- 单条历史正文截断到 2000 字；assistant 历史里把图像信息压缩成 `[本轮生成 2 张图]`（模型看不到图，不给 URL，避免它编造图片内容）。
- 上下文只放**文字**，从不回传图片 base64 —— 成本与体积都会爆。

### 1.6 关键架构决策：编排活在 SSE 请求里，但状态写库在前

- `POST /messages` 的 handler 内启动 `runAgentTurn()`；**每次状态变更先写库，再 `emit()`**。
- 客户端断开（`req.on('close')`）**不中止** `runAgentTurn`：它继续提交、轮询、写库到终态，只是 `emit()` 变空操作。用户回到页面时 `GET /sessions/:id` 看到完整结果。
- 只有在**显式取消**（`POST /messages/:id/cancel`）或进程退出时，run 才提前结束。
- API 进程崩溃的兜底（镜像 `imageChat` 的既有做法）：`GET /sessions/:id` 时把 `status='streaming'` 且 `createdAt` 早于 120s 的消息标 `failed`，`error='生成中断，请重发'`；其 `pending` 且无 `generationId` 的图片同步标 `failed`。
- **不引入跨进程事件总线**。图片状态以 `GeneratedImage` 为唯一真相，`AgentChatImage.status` 只是缓存，视图层永远以 join 结果为准（与 `imageChat.ts:145 turnView` 完全同构）。

### 1.7 为何不复用 `ImageChatSession`

| | `ImageChatSession` | `AgentChatSession`（本设计） |
| --- | --- | --- |
| 模型 | Gemini 原生图片模型，一个会话一条多轮图片链 | 任意语言模型 + 任意绘图模型 |
| 记忆 | 上游原生多轮（回放 thoughtSignature） | 我们自己拼 messages 数组 |
| 产物 | 每轮 1 张，串行依赖上一张 | 每轮 0~4 张，互相独立 |
| 结论 | 两条链路互不侵入，**只共享 `generateImage()` 和 `AgentChatImage→GeneratedImage` 的外键** | |

---

## 2. 文件列表

### 2.1 后端（新增 7 / 修改 2）

| 相对路径 | 新增/修改 | 职责（一句话） |
| --- | --- | --- |
| `backend/src/services/agentChat.ts` | 新增 | 会话/消息/图片的持久化与视图装配：CRUD、position 分配、`*View` 组装（含 `imageUrlForAccess`）、常量导出、`setImagesKept` 保活与自愈 |
| `backend/src/services/agentChatPrompt.ts` | 新增 | **纯函数**：system prompt 常量、上下文裁剪 `buildAgentMessages()`、容错解析 `parseAgentPlan()`、trace 构造。无 IO，可单测 |
| `backend/src/services/agentChatStream.ts` | 新增 | SSE 传输层：`createSseWriter(req, res)` 返回 `{emit(event,data), ping(), close(), closed}`；负责 header、`no-transform`、心跳、断连空写 |
| `backend/src/services/agentChatRun.ts` | 新增 | 编排核心 `runAgentTurn()`：加载历史→调语言模型→解析计划→建消息行→提交 `generateImage()`→轮询→事件发射→保活→终态写库。**唯一允许调用 `generateImage()` 的地方** |
| `backend/src/routes/agentChat.ts` | 新增 | 8 个 REST/SSE 端点 + express-validator 校验 + `handleValidationErrors` |
| `backend/src/middleware/rateLimits.ts` | 修改 | 追加 `agentChatRateLimit`（IP 维度，60 次/小时，站点配置 `agent_chat_rate_limit` 可覆盖） |
| `backend/src/app.ts` | 修改 | 在 `app.use('/api', 404)` **之前**（紧跟第 237 行 `/api/image-chat`）注册 `app.use('/api/agent', agentChatRouter)` |
| `backend/tests/agentChat.test.ts` | 新增 | 纯函数单测：`parseAgentPlan` 各分支、`buildAgentMessages` 裁剪、`agentImageView` 状态派生 |
| `backend/tests/agentChatSubmission.test.ts` | 新增 | mock `generateImage` / `requestLanguageChatWithFailover` 的行为测试：正常出图、0 张图、额度 429 截断、解析失败降级、取消 |

### 2.2 前端（新增 9 / 修改 4）

| 相对路径 | 新增/修改 | 职责（一句话） |
| --- | --- | --- |
| `frontend/src/api/agentChatStream.ts` | 新增 | `fetch` + `ReadableStream` 读 SSE：`streamAgentMessage(sessionId, body, handlers, signal)`；处理 401、非 2xx、`\n\n` 分帧、`event:`/`data:` 解析 |
| `frontend/src/api/index.ts` | 修改（**只在文件末尾追加**） | Agent 全部 TS 类型 + REST 函数 + 常量（`AGENT_MAX_IMAGES_PER_TURN` 等）+ `AGENT_API_PREFIX`。**复用现有 axios 实例 `api`，不新建** |
| `frontend/src/hooks/useAgentChat.ts` | 新增 | 会话/消息状态机（`useCallback`/`useReducer` 实现，**不建 Zustand store**，避免与生图 store 冲突）：加载、发消息、流式合并、取消、删除 |
| `frontend/src/pages/AgentChatPage.tsx` | 新增 | 页面骨架：会话侧栏 + 消息流 + 输入区 + 模型选择 + 空态/加载态 |
| `frontend/src/components/agent/AgentSessionList.tsx` | 新增 | 会话列表、重命名、删除、新建 |
| `frontend/src/components/agent/AgentMessageList.tsx` | 新增 | 消息流容器：自动滚底、流式光标、错误条、空态引导 |
| `frontend/src/components/agent/AgentMessageBubble.tsx` | 新增 | 单条消息：user/assistant 两种气泡、Markdown 渲染（复用 `streamdown`）、状态徽标 |
| `frontend/src/components/agent/AgentImageGrid.tsx` | 新增 | 一轮 1~4 张图的自适应网格：占位/进度/失败重试提示/点击大图预览，用 `ProgressiveImage` |
| `frontend/src/components/agent/AgentComposer.tsx` | 新增 | 输入框 + 语言模型选择 + 绘图模型选择 + 比例选择 + 发送/停止按钮 |
| `frontend/src/styles/agent-chat.css` | 新增 | 本页专属样式，**只用 `--theme-*` 变量与 `.card/.btn-primary/.input-field` 等既有类**，禁止硬编码 hex |
| `frontend/src/main.tsx` | 修改 | 追加 `import './styles/agent-chat.css';` |
| `frontend/src/App.tsx` | 修改 | 新增 `lazy` 导入与 `<Route path="/agent" element={<AgentChatPage />} />`（挂在 `PermissionRoute permission="canUseWorkspace"` 内） |
| `frontend/src/components/layout/AppLayout.tsx` | 修改 | `navItems` 加 `{ to:'/agent', icon: Bot, label:'AI 助手', group:'core', permission:'canUseWorkspace' }`；`pageTitles` 加 `'/agent': 'AI 助手'`；`mobilePrimaryPaths` 加 `'/agent'` |

### 2.3 文档

| 相对路径 | 说明 |
| --- | --- |
| `docs/AGENT_MODULE_DESIGN.md` | 本文档（设计 + 任务分解） |
| `docs/agent-chat-sequence.mermaid` | §4.1 主流程时序图源文件 |
| `docs/agent-chat-cancel.mermaid` | §4.2 取消分支时序图源文件 |
| `docs/agent-chat-failure.mermaid` | §4.3 失败分支时序图源文件 |
| `docs/agent-chat-class.mermaid` | §3.1 类图源文件 |

---

## 3. 数据结构与接口

### 3.1 类图

```mermaid
classDiagram
    direction LR

    class AgentChatRouter {
        <<express Router>>
        +GET /models
        +GET /sessions
        +POST /sessions
        +GET /sessions/:id
        +PATCH /sessions/:id
        +DELETE /sessions/:id
        +POST /sessions/:id/messages (SSE)
        +POST /sessions/:id/messages/:messageId/cancel
    }

    class AgentChatService {
        +AGENT_MAX_IMAGES_PER_TURN: number = 4
        +AGENT_MAX_IMAGES_PER_HOUR_PER_SESSION: number = 12
        +AGENT_MAX_TEXT_LENGTH: number = 4000
        +AGENT_MAX_TITLE_LENGTH: number = 80
        +listAgentModels(): Promise~AgentModelCatalog~
        +listSessions(userId, limit): Promise~AgentChatSessionView[]~
        +createSession(userId, input): Promise~AgentChatSessionView~
        +getSession(userId, sessionId): Promise~AgentChatSessionDetail~
        +updateSession(userId, sessionId, input): Promise~AgentChatSessionView~
        +deleteSession(userId, sessionId): Promise~void~
        +prepareTurn(userId, sessionId, input): Promise~AgentTurnPlan~
        +beginTurn(plan): Promise~StartedTurn~
        +finishTurn(messageId, status, patch): Promise~void~
        +cancelTurn(userId, sessionId, messageId): Promise~AgentChatMessageView~
        +keepAgentImages(userId, generationIds): Promise~void~
        +reconcileSession(userId, sessionId): Promise~void~
        +loadHistory(sessionId, excludeMessageId): Promise~AgentHistoryTurn[]~
        +countImagesLastHour(sessionId): Promise~number~
    }

    class AgentPromptKit {
        <<pure functions>>
        +AGENT_SYSTEM_PROMPT: string
        +AGENT_HISTORY_CHAR_BUDGET: number = 12000
        +AGENT_MIN_HISTORY_TURNS: number = 6
        +buildAgentMessages(history, currentText): LanguageChatMessage[]
        +parseAgentPlan(content, limits): AgentPlan
        +planTrace(plan): AgentTraceEntry
    }

    class AgentRunOrchestrator {
        +runAgentTurn(input, emit, signal): Promise~void~
        -callPlanner(resolved, messages): Promise~PlannerResult~
        -submitImages(plan, ctx, emit): Promise~SubmittedImage[]~
        -pollImages(submitted, ctx, emit, signal): Promise~void~
    }

    class AgentSseWriter {
        +emit(event: AgentSseEvent, data): void
        +ping(): void
        +close(): void
        +readonly closed: boolean
    }

    class LanguageModelConfig {
        <<existing>>
        +loadLanguageModelConfig(kind?): Promise~LanguageModelConfig~
        +resolveLanguageModel(config, requested?): ResolvedLanguageModel
    }

    class LanguageFailover {
        <<existing>>
        +requestLanguageChatWithFailover(resolved, request): Promise~LanguageRouteResult~
    }

    class GenerationService {
        <<existing>>
        +generateImage(request, ip, userId, options?): Promise~GenerateImageResponse~
        +failGeneration(id, error, diagnostics?, guard?): Promise~boolean~
    }

    class ImageAccess {
        <<existing>>
        +imageUrlForAccess(record): string
        +thumbnailUrlForAccess(record): string
    }

    class ImageLifecycle {
        <<existing>>
        +setImagesKept(userId, ids, keep): Promise~KeepImageResult[]~
    }

    class ImageModelCatalog {
        <<existing>>
        +loadImageToolModels(): Promise~ImageToolCatalog~
    }

    %% ---- 实体 ----
    class AgentChatSession {
        +id: string
        +userId: string
        +title: string
        +provider: string  // 语言模型 provider
        +model: string     // 语言模型 model
        +createdAt: Date
        +updatedAt: Date
    }

    class AgentChatMessage {
        +id: string
        +sessionId: string
        +position: number
        +role: user 或 assistant
        +content: string
        +trace: string     // JSON AgentTraceEntry[]
        +status: MessageStatus
        +error: string
        +imageCount: number
        +provider: string
        +model: string
        +createdAt: Date
        +updatedAt: Date
        +completedAt: Date 可为 null
    }

    class AgentChatImage {
        +id: string
        +messageId: string
        +position: number
        +generationId: string 可为 null
        +prompt: string
        +status: pending 或 running 或 completed 或 failed
        +error: string
        +createdAt: Date
        +updatedAt: Date
    }

    class GeneratedImage {
        <<existing>>
        +id: string
        +userId: string
        +status: string
        +imageUrl: string
        +thumbnailUrl: string
        +isPublic: boolean
        +accessToken: string
        +lifecycle: string
        +idempotencyKey: string 可为 null
    }

    %% ---- 视图 / DTO ----
    class AgentModelCatalog {
        +defaultModel: string
        +models: AgentLanguageModelOption[]
        +imageModels: AgentImageModelOption[]
    }
    class AgentLanguageModelOption {
        +selection: string   // "provider::model"
        +label: string
        +provider: string
        +model: string
    }
    class AgentImageModelOption {
        +provider: string
        +model: string
        +label: string
        +ratios: string[]
    }
    class AgentChatSessionView {
        +id: string
        +title: string
        +provider: string
        +model: string
        +createdAt: string
        +updatedAt: string
        +messageCount: number
        +coverUrl: string 可为 null
    }
    class AgentChatImageView {
        +index: number
        +generationId: string 可为 null
        +status: ImageStatus
        +prompt: string
        +imageUrl: string 可为 null
        +thumbnailUrl: string 可为 null
        +error: string
    }
    class AgentChatMessageView {
        +id: string
        +role: user 或 assistant
        +content: string
        +status: MessageStatus
        +error: string
        +trace: AgentTraceEntry[]
        +images: AgentChatImageView[]
        +provider: string
        +model: string
        +createdAt: string
        +completedAt: string 可为 null
    }
    class AgentChatSessionDetail {
        +session: AgentChatSessionView
        +messages: AgentChatMessageView[]
    }
    class AgentTurnPlan {
        +sessionId: string
        +userId: string
        +text: string
        +languageSelection: string
        +imageProvider: string
        +imageModel: string
        +aspectRatio: string
        +allowedRatios: string[]
        +history: AgentHistoryTurn[]
        +sessionTitle: string 可为 null
    }
    class AgentPlan {
        +reply: string
        +images: AgentPlanImage[]
    }
    class AgentPlanImage {
        +prompt: string
        +aspectRatio: string 可为 undefined
    }

    %% ---- 关系 ----
    AgentChatRouter ..> AgentChatService : uses
    AgentChatRouter ..> AgentRunOrchestrator : POST /messages
    AgentChatRouter ..> AgentSseWriter : creates
    AgentChatRouter ..> LanguageModelConfig : /models
    AgentChatRouter ..> ImageModelCatalog : /models

    AgentRunOrchestrator ..> AgentChatService
    AgentRunOrchestrator ..> AgentPromptKit
    AgentRunOrchestrator ..> AgentSseWriter : emit
    AgentRunOrchestrator ..> LanguageFailover : planner call
    AgentRunOrchestrator ..> LanguageModelConfig : resolve
    AgentRunOrchestrator ..> GenerationService : generateImage()
    AgentRunOrchestrator ..> ImageLifecycle : setImagesKept()

    AgentChatService ..> ImageAccess : 组装 URL 唯一入口
    AgentChatService ..> ImageLifecycle : 保活/自愈

    AgentChatSession "1" o-- "*" AgentChatMessage : messages
    AgentChatMessage "1" o-- "*" AgentChatImage : images
    AgentChatImage "*" --> "0..1" GeneratedImage : generationId (SetNull)

    AgentChatService ..> AgentChatSessionView : produces
    AgentChatService ..> AgentChatSessionDetail : produces
    AgentChatSessionDetail *-- AgentChatMessageView
    AgentChatMessageView *-- AgentChatImageView
    AgentPromptKit ..> AgentPlan : produces
    AgentPlan *-- AgentPlanImage
    AgentChatService ..> AgentTurnPlan : produces
    AgentTurnPlan *-- AgentHistoryTurn
    AgentChatService ..> AgentModelCatalog : produces
    AgentModelCatalog *-- AgentLanguageModelOption
    AgentModelCatalog *-- AgentImageModelOption
```

### 3.2 TypeScript 接口定义（后端 `backend/src/services/agentChat.ts`）

```ts
// ─── 状态机 ───────────────────────────────────────────────────────────────
/** 消息状态机：pending → streaming → completed | failed | cancelled */
export type AgentMessageStatus = 'pending' | 'streaming' | 'completed' | 'failed' | 'cancelled';
/** 图片状态机：pending → running → completed | failed（与 GeneratedImage.status 同词汇表） */
export type AgentImageStatus = 'pending' | 'running' | 'completed' | 'failed';

// ─── 常量 ─────────────────────────────────────────────────────────────────
export const AGENT_MAX_TEXT_LENGTH = 4000;
export const AGENT_MAX_TITLE_LENGTH = 80;
export const AGENT_MAX_IMAGES_PER_TURN = 4;
export const AGENT_MAX_IMAGES_PER_HOUR_PER_SESSION = 12;
export const AGENT_MAX_PROMPT_LENGTH = 1000;
export const AGENT_STALE_STREAMING_MS = 120_000;
export const AGENT_POLL_INTERVAL_MS = 1_500;
export const AGENT_POLL_TIMEOUT_MS = 8 * 60_000;

// ─── 视图 ─────────────────────────────────────────────────────────────────
export interface AgentLanguageModelOption {
  selection: string;   // "provider::model"，可直接回传给 POST /messages
  label: string;
  provider: string;
  model: string;
}
export interface AgentImageModelOption {
  provider: string;
  model: string;
  label: string;
  ratios: string[];    // 该模型支持的 aspectRatio
}
export interface AgentModelCatalog {
  defaultModel: string;
  models: AgentLanguageModelOption[];
  imageModels: AgentImageModelOption[];
}

export interface AgentChatSessionView {
  id: string;
  title: string;
  provider: string;
  model: string;
  createdAt: string;   // ISO 8601
  updatedAt: string;
  messageCount: number;
  coverUrl: string | null;   // 最近一张完成图的缩略图（thumbnailUrlForAccess）
}

export interface AgentChatImageView {
  index: number;             // 1-based，= AgentChatImage.position
  generationId: string | null;
  status: AgentImageStatus;
  prompt: string;
  imageUrl: string | null;      // 仅 completed 时非空，且经 imageUrlForAccess()
  thumbnailUrl: string | null;  // 仅 completed 时非空，且经 thumbnailUrlForAccess()
  error: string;
}

export type AgentTraceEntry =
  | { type: 'plan'; provider: string; model: string; imageCount: number; degraded: boolean }
  | { type: 'image'; index: number; generationId: string | null; status: AgentImageStatus; error?: string }
  | { type: 'error'; code: string; message: string };

export interface AgentChatMessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  status: AgentMessageStatus;
  error: string;
  trace: AgentTraceEntry[];
  images: AgentChatImageView[];
  provider: string;
  model: string;
  createdAt: string;
  completedAt: string | null;
}

export interface AgentChatSessionDetail {
  session: AgentChatSessionView;
  messages: AgentChatMessageView[];  // 按 position 升序
}

// ─── 入参 ─────────────────────────────────────────────────────────────────
export interface CreateAgentSessionInput { provider?: string; model?: string; title?: string; }
export interface UpdateAgentSessionInput { title?: string; provider?: string; model?: string; }

export interface SubmitAgentMessageInput {
  text: string;
  /** 语言模型选择 "provider::model"；省略沿用会话记录 */
  model?: string;
  /** 绘图渠道；省略用站点默认（loadImageToolModels().defaultModel） */
  imageProvider?: string;
  imageModel?: string;
  aspectRatio?: string;
  idempotencyKey?: string;   // 仅用于日志关联，DB 无列，不参与去重
}

/** 编排层使用的不可变计划快照 */
export interface AgentTurnPlan {
  sessionId: string;
  userId: string;
  text: string;
  ipAddress: string;
  languageSelection: string;
  imageProvider: string;
  imageModel: string;
  /** 请求级比例（已按 allowedRatios 兜底） */
  aspectRatio: string;
  /** 所选绘图模型实际启用的比例；解析计划时用它做校验 */
  allowedRatios: string[];
  history: AgentHistoryTurn[];
  sessionTitle: string | null;   // 会话无标题时取 message 文本前 40 字
}

export interface AgentHistoryTurn {
  role: 'user' | 'assistant';
  content: string;
  imageCount: number;
}

export interface StartedTurn {
  userMessageId: string;
  assistantMessageId: string;
}
```

`backend/src/services/agentChatPrompt.ts`：

```ts
import type { LanguageChatMessage } from './languageClient';

export interface AgentPlanImage { prompt: string; aspectRatio?: string; }
export interface AgentPlan { reply: string; images: AgentPlanImage[]; degraded: boolean; }

export function buildAgentMessages(
  history: AgentHistoryTurn[],
  currentText: string,
): LanguageChatMessage[];

export function parseAgentPlan(
  content: string,
  options: {
    maxImages: number;
    maxPromptLength: number;
    maxReplyLength: number;
    fallbackAspectRatio: string;
    /** 所选绘图模型启用的比例；不是全量枚举 */
    allowedAspectRatios: readonly string[];
  },
): AgentPlan;
```

`backend/src/services/agentChatStream.ts`：

```ts
export type AgentSseEvent =
  | 'meta' | 'phase' | 'delta' | 'image' | 'done' | 'error' | 'ping';

export interface AgentSseWriter {
  readonly closed: boolean;
  emit(event: AgentSseEvent, data: unknown): void;
  ping(): void;
  close(): void;
}

/** 设置 header、启动 15s 心跳、监听 res/req close；写失败一律静默 */
export function createSseWriter(req: Request, res: Response): AgentSseWriter;
```

### 3.3 REST 端点

前缀 `/api/agent`，全部需要登录 + `canUseWorkspace`（复用 `const signedIn = [userAuthMiddleware, requireUserPermission('canUseWorkspace')]`）。请求体上限沿用 `app.ts` 全局 `express.json({ limit: '64kb' })`（只传文本，**不需要**为 `/api/agent` 单独挂大 body，这是与 imageChat 的关键差异）。

| 方法 | 路径 | 请求体 | 成功响应 |
| --- | --- | --- | --- |
| GET | `/models` | – | 200 `AgentModelCatalog` |
| GET | `/sessions` | – | 200 `{ sessions: AgentChatSessionView[] }`（`updatedAt` 倒序，最多 50） |
| POST | `/sessions` | `{ provider?, model?, title? }` | 201 `AgentChatSessionView` |
| GET | `/sessions/:id` | – | 200 `AgentChatSessionDetail`（`Cache-Control: no-store`） |
| PATCH | `/sessions/:id` | `{ title?, provider?, model? }` | 200 `AgentChatSessionView` |
| DELETE | `/sessions/:id` | – | 200 `{ success: true }` |
| POST | `/sessions/:id/messages` | `SubmitAgentMessageInput` | 200 **`text/event-stream`**（见 §3.4；失败在流内以 `error` 事件返回） |
| POST | `/sessions/:id/messages/:messageId/cancel` | – | 200 `AgentChatMessageView`（幂等；已终态则原样返回） |

校验规则（`express-validator`，全部走 `handleValidationErrors`）：

```
param('id').isUUID()
param('messageId').isUUID()
body('text').isString().trim().isLength({ min:1, max: AGENT_MAX_TEXT_LENGTH })
body('model')          .optional().isString().trim().isLength({ min:3, max:300 })
body('imageProvider')  .optional().isString().trim().isLength({ min:1, max:128 })
body('imageModel')     .optional().isString().trim().isLength({ min:1, max:128 })
body('aspectRatio')    .optional().custom(isImageAspectRatio)     // 复用 services/imageModelPresets
body().custom(...)     // imageProvider 与 imageModel 必须同时给或同时不给
title  body('title')   .optional().isString().trim().isLength({ max: AGENT_MAX_TITLE_LENGTH })
```

`agentChatRateLimit` 只挂在 `POST /sessions/:id/messages`。**不使用 `keyGenerator`**（`express-rate-limit@7` 自定义 keyGenerator 会触发 IPv6 校验错误），保持默认 IP 维度；每用户图片预算由 `AGENT_MAX_IMAGES_PER_HOUR_PER_SESSION` 在服务层兜底。

### 3.4 SSE 事件协议（前后端唯一契约）

响应头：

```
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache, no-transform      ← no-transform 让 compression 中间件跳过压缩
Connection: keep-alive
X-Accel-Buffering: no                      ← 若前置 Nginx
```

帧格式（严格 `event: <name>\ndata: <json>\n\n`）：

| event | data 结构 | 触发时机 | 前端行为 |
| --- | --- | --- | --- |
| `meta` | `{ sessionId, userMessageId, assistantMessageId, provider, model }` | 立即，header 之后第一帧 | 插入占位 user/assistant 消息，进入 streaming 态 |
| `phase` | `{ phase: 'thinking' \| 'submitting' \| 'waiting' }` | 三阶段切换 | 显示"思考中 / 提交生图 / 出图中"状态行 |
| `delta` | `{ text: string }` | 回复正文分块，8~20 字/块，间隔 18ms | 追加到 assistant 正文（打字机） |
| `image` | `AgentChatImageView`（**全量快照**） | 占位创建 / 拿到 `generationId` / 轮询状态变化 / 终态 | 按 `index` upsert 该图卡片 |
| `done` | `{ messageId, status: 'completed', imageCount }` | 全部图片终态（或 0 张图）后 | 落定 assistant 消息，刷新会话列表 |
| `error` | `{ code, message, messageId? }` | 不可恢复错误 | 消息标 failed，展示错误条 |
| `ping` | `{}` | 每 15s 无数据时 | 忽略 |

`error` 事件的 `code` 取值（前端只需按 code 分支；**只有这 5 个会出现在 `error` 事件里**）：

```
quota_exhausted    额度用完（用户/全站），已提交部分继续
queue_unavailable  队列或 worker 不可用
model_unavailable  语言模型不可用 / 未配置 / 超时
cancelled          用户主动取消
internal           其他未分类错误
```

图片级失败**不走** `error` 事件：单张图失败通过 `image` 事件的 `status='failed'` + `error` 字段表达，前端在该图卡片上展示。计划解析失败也不发 `error`（降级为纯文字，只在 `trace` 里记 `degraded: true`）。

事件顺序保证（正常轮次）：

```
meta → phase(thinking) → delta* → phase(submitting) → image(1..N, pending)
     → image(1..N, running, generationId) → phase(waiting)
     → image(k, completed, urls)... → done
```

取消分支：`… → image(k, cancelled→failed, error='已取消') → error(cancelled)` → 流关闭。
失败分支：模型不可用 → `error(model_unavailable)` 后直接关闭，assistant 消息 `status='failed'`。

---

## 4. 调用时序

### 4.1 主流程：发消息 → SSE → 模型 → 工具生图 → 推送图片 → 完成

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户浏览器<br/>AgentChatPage
    participant H as useAgentChat hook
    participant S as agentChatStream.ts fetch
    participant R as routes/agentChat.ts
    participant SVC as services/agentChat.ts
    participant RUN as services/agentChatRun.ts
    participant PK as agentChatPrompt.ts
    participant LMC as languageModelConfig.ts
    participant LF as languageFailover.ts
    participant GEN as services/generation.ts
    participant Q as BullMQ worker
    participant DB as PostgreSQL
    participant W as SseWriter

    U->>H: 点击发送（text, model, imageProvider, aspectRatio）
    H->>S: streamAgentMessage(sessionId, body, handlers, signal)
    S->>R: POST /api/agent/sessions/:id/messages<br/>Authorization: Bearer <token>
    R->>R: 校验 body（express-validator）
    R->>SVC: prepareTurn(userId, sessionId, input)
    SVC->>DB: 读 session（校验归属）
    SVC->>DB: countImagesLastHour(sessionId)
    SVC->>LMC: loadLanguageModelConfig('language')
    LMC-->>SVC: LanguageModelConfig
    SVC->>LMC: resolveLanguageModel(config, input.model)
    LMC-->>SVC: {selection, provider, model, apiKey, baseUrl, apiProtocol, fallbacks?}
    SVC->>SVC: 校验 imageProvider/imageModel ∈ loadImageToolModels()
    SVC->>SVC: loadHistory(sessionId) → buildAgentMessages() 用
    SVC-->>R: AgentTurnPlan
    R->>W: createSseWriter(req,res)<br/>Header: text/event-stream, no-transform
    R->>SVC: beginTurn(plan)
    SVC->>DB: $transaction: session.updatedAt=now，<br/>建 user message(position=N+1)，<br/>建 assistant message(position=N+2, status=streaming)
    SVC-->>R: {userMessageId, assistantMessageId}
    R->>W: emit('meta', {sessionId, userMessageId, assistantMessageId, provider, model})
    W-->>S: meta
    S-->>H: onMeta → 插入占位消息
    H-->>U: 渲染用户气泡 + "思考中"

    R->>RUN: runAgentTurn(plan, emit, abortSignal)
    RUN->>W: emit('phase', {phase:'thinking'})
    W-->>H: onPhase → 状态行"思考中"
    RUN->>PK: buildAgentMessages(history, text)
    PK-->>RUN: LanguageChatMessage[]
    RUN->>LF: requestLanguageChatWithFailover(resolved,<br/>{messages, temperature:0.6, maxTokens:1600, jsonMode:true, timeoutMs:90000})
    LF->>LF: withAiConcurrencyLimit(requestLanguageChat)
    Note over LF: jsonMode 400 时自动降级重试<br/>多渠道按 fallbacks 顺序切换
    LF-->>RUN: {content, provider, model, ok}
    RUN->>PK: parseAgentPlan(content, limits)
    PK-->>RUN: AgentPlan {reply, images[0..4], degraded}

    loop 分块推送 reply
        RUN->>W: emit('delta', {text: chunk})
        W-->>H: onDelta → 追加正文（打字机）
    end

    RUN->>W: emit('phase', {phase:'submitting'})
    loop 每张计划图 index=1..N
        RUN->>SVC: createImageRow(messageId, index, prompt)
        SVC->>DB: insert AgentChatImage(status='pending')
        RUN->>W: emit('image', {index, status:'pending', prompt, generationId:null})
        RUN->>GEN: generateImage({prompt, negPrompt:'', provider, model,<br/>style:'default', aspectRatio, resolution:'1k',<br/>idempotencyKey:`agent:${messageId}:${index}`},<br/>ipAddress, userId, {execution:'server'})
        GEN->>DB: $transaction: reserveGenerationSlot（额度预占）<br/>+ GeneratedImage(status='pending', jobPayload)
        GEN->>Q: enqueueGenerationJob(id)
        GEN-->>RUN: {id, imageUrl:'', pending:true}
        RUN->>SVC: bindGeneration(imageRowId, generationId, status='running')
        SVC->>DB: update AgentChatImage.generationId
        RUN->>W: emit('image', {index, status:'running', generationId, prompt})
    end

    RUN->>W: emit('phase', {phase:'waiting'})
    loop 每 1500ms，直到全部终态或 8min 超时
        RUN->>DB: findMany GeneratedImage where id in (...)
        alt 状态变化
            RUN->>DB: update AgentChatImage.status
            opt status='completed'
                RUN->>DB: setImagesKept(userId, [generationId], true)
            end
            RUN->>W: emit('image', AgentChatImageView<br/>{imageUrl: imageUrlForAccess(g), thumbnailUrl: thumbnailUrlForAccess(g)})
        end
    end

    RUN->>SVC: finishTurn(messageId, 'completed',<br/>{content, imageCount, provider, model, completedAt, trace})
    SVC->>DB: update AgentChatMessage，session.updatedAt=now
    RUN->>W: emit('done', {messageId, status:'completed', imageCount})
    W->>W: close()
    W-->>S: done → 流结束
    S-->>H: onDone
    H->>H: getAgentSessions() 刷新列表
    H-->>U: 落定气泡、图片网格、"复制/重发"可用
```

### 4.2 取消分支

```mermaid
sequenceDiagram
    autonumber
    participant U as 用户
    participant H as useAgentChat
    participant S as agentChatStream
    participant R as routes/agentChat
    participant SVC as services/agentChat
    participant RUN as agentChatRun
    participant W as SseWriter
    participant DB as PostgreSQL
    participant Q as BullMQ worker

    U->>H: 点击"停止"
    H->>S: controller.abort()（中断 fetch）
    H->>R: POST /sessions/:id/messages/:messageId/cancel
    R->>SVC: cancelTurn(userId, sessionId, messageId)
    SVC->>DB: updateMany AgentChatMessage<br/>where status in ('pending','streaming')<br/>→ status='cancelled', error='已取消', completedAt=now
    SVC->>DB: updateMany AgentChatImage<br/>where messageId, generationId IS NULL, status='pending'<br/>→ status='failed', error='已取消'
    SVC-->>R: AgentChatMessageView
    R-->>H: 200 落定视图
    Note over RUN: run 内部的 AbortController 同步触发；<br/>轮询循环退出；不再提交剩余图片
    RUN->>W: emit('error', {code:'cancelled'})（若流仍存活）
    W->>W: close()
    Note over Q: 已入队的生成任务<br/>无法取消（队列无 cancel 接口）<br/>会正常跑完并留在图库
    H-->>U: 气泡标记"已取消"，已提交的图仍会陆续出现在画集
```

### 4.3 失败分支（模型不可用 / 额度耗尽 / 单图失败）

```mermaid
sequenceDiagram
    autonumber
    participant RUN as agentChatRun
    participant LF as languageFailover
    participant GEN as services/generation
    participant SVC as services/agentChat
    participant DB as PostgreSQL
    participant W as SseWriter
    participant H as useAgentChat

    alt 语言模型整体不可用
        RUN->>LF: requestLanguageChatWithFailover(...)
        LF-->>RUN: throw HttpError(502/504, msg)
        RUN->>SVC: finishTurn(messageId,'failed',{error:msg})
        SVC->>DB: update AgentChatMessage.status='failed'
        RUN->>W: emit('error',{code:'model_unavailable', message})
        W->>W: close()
        W-->>H: 错误条 + "重发"
    else 提交第 k 张时额度耗尽（HttpError 429）
        RUN->>GEN: generateImage(第 k 张任务)
        GEN-->>RUN: throw HttpError(429,'今日额度已用完')
        RUN->>SVC: 第 k..N 张标 failed（error='额度不足，未提交'）
        SVC->>DB: updateMany AgentChatImage
        RUN->>W: emit('error',{code:'quota_exhausted', message})
        Note over RUN: 已提交的 1..k-1 张继续轮询到终态
        RUN->>W: emit('image', ...) × 已完成图
        RUN->>SVC: finishTurn(messageId,'completed',{error:''})（回复文本已产出）
        RUN->>W: emit('done',{imageCount: k-1})
    else 队列/worker 不可用（503）
        RUN->>GEN: generateImage(第 k 张任务)
        GEN-->>RUN: throw HttpError(503)
        RUN->>SVC: 第 k..N 张标 failed（error='生成队列不可用'）
        RUN->>W: emit('error',{code:'queue_unavailable', message})
        RUN->>W: emit('done',{imageCount: k-1})
    else 单张生成任务最终失败（worker 记为 failed）
        RUN->>DB: 读到 GeneratedImage.status='failed'
        RUN->>SVC: update AgentChatImage.status='failed', error=生成错误
        RUN->>W: emit('image',{index, status:'failed', error})
        Note over DB: 额度由 failGeneration() 事务内退还，<br/>Agent 不做任何补偿
        RUN->>W: emit('done',{imageCount: 成功张数})
    else 计划解析失败（JSON 不合法）
        RUN->>RUN: parseAgentPlan → {reply: 原始文本, images: [], degraded:true}
        RUN->>W: emit('delta', ...) 原始文本
        RUN->>W: emit('done',{imageCount:0})
        Note over RUN: 不发 error 事件，只在 trace 记 degraded
    end
```

---

## 5. 任务列表（按依赖顺序，共 5 个）

> 每个任务都可直接派给工程师执行。**所有任务完成前不允许改动** `backend/src/services/generation.ts`、`generationRunner.ts`、`imageChat.ts`、`imageModelPresets.ts`、`theme/palette.ts`、`prisma/schema.prisma`。

### T01 · 后端会话与消息服务层（P0）

- **涉及文件**：
  - `backend/src/services/agentChat.ts`（新增）
  - `backend/src/services/agentChatPrompt.ts`（新增）
  - `backend/tests/agentChat.test.ts`（新增）
- **依赖**：无
- **要点**：
  1. `agentChat.ts` 严格对照 `services/imageChat.ts` 的写法：`withDatabaseRetry(label, fn)` 包裹每次读写；`findOwnedSession` 抛 `HttpError(404,'会话不存在或已删除')`；`$transaction` 内先 `session.update({updatedAt})` 抢行锁再算 `position`。
  2. `messageView()` / `imageView()` **必须**以 join 到的 `GeneratedImage` 为状态真相（照抄 `imageChat.ts:145 turnView` 的 `unfinished` 逻辑），URL 只能走 `imageUrlForAccess()` / `thumbnailUrlForAccess()`。
  3. `getSession()` 内做两件自愈：① `status='streaming'` 且 `createdAt < now-120s` 的消息标 `failed`；② 对 `completed` 且 `generation.lifecycle==='active'` 的图片调 `setImagesKept`。
  4. `listAgentModels()`：语言模型来自 `loadLanguageModelConfig('language')` + `languageModelLabel()` 生成 `label`；图片模型来自 `loadImageToolModels()`，**必须 `.filter(model => model.textToImage)`**（只支持改图的模型一旦被选到，ratio 模式提交必 400），再把 `id`（`provider|model`）拆成 `provider`/`model`，`ratios` 直接透传。
  5. `prepareTurn` 必须做**比例兜底**（§1.3 的 `coerceAspectRatio`）：从 `loadImageToolModels()` 找到所选 `imageProvider/imageModel` 的 `ratios`，写出 `AgentTurnPlan.allowedRatios` 与已兜底的 `aspectRatio`。找不到该模型 → `HttpError(400, '请选择可用的绘图模型')`。
  6. `agentChatPrompt.ts` 全部为纯函数，`AGENT_SYSTEM_PROMPT` 里必须写清 §1.3 的 JSON 契约、`aspectRatio` 合法枚举、最多 4 张、以及"不要输出图片 URL/不要承诺未生成的内容"。
  7. 测试覆盖：`parseAgentPlan` 的 5 条分支（合法 JSON / 夹杂说明文字 / 完全非 JSON / images 超限截断 + prompt 去重 / 比例不在 `allowedAspectRatios` 时回落）；`buildAgentMessages` 的裁剪与首条锚点保留；`imageView` 在 generation 为 `pending/completed/failed` 时的派生结果；`coerceAspectRatio` 的 4 条优先级。
- **验收**：`cd backend && npx vitest run tests/agentChat.test.ts` 全绿；`npx tsc --noEmit` 通过。

### T02 · 后端 SSE 编排与路由（P0）

- **涉及文件**：
  - `backend/src/services/agentChatStream.ts`（新增）
  - `backend/src/services/agentChatRun.ts`（新增）
  - `backend/src/routes/agentChat.ts`（新增）
  - `backend/src/middleware/rateLimits.ts`（修改：追加 `agentChatRateLimit`）
  - `backend/src/app.ts`（修改：注册 `/api/agent`）
  - `backend/tests/agentChatSubmission.test.ts`（新增）
- **依赖**：T01
- **要点**：
  1. `createSseWriter`：用 `res.status(200); res.set({...}); res.flushHeaders();`（**不要**用 `res.writeHead`，它会丢掉之前 set 的 header）；header 必须是 `Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache, no-transform`、`Connection: keep-alive`、`X-Accel-Buffering: no`。`no-transform` 已核实可让 `compression` 跳过（`node_modules/compression/index.js:315 shouldTransform`），**顺序上必须在第一次 `res.write` 之前设置完**。15s `setInterval` 发 `event: ping\ndata: {}\n\n`；`res.on('close')` 与 `req.on('close')` 都置 `closed=true` 并 `clearInterval`；所有 `res.write` 包 `try/catch` 静默（客户端已断开时写会抛）。
  2. `runAgentTurn` 签名 `(input: RunInput, emit: (e: AgentSseEvent, d: unknown) => void, signal: AbortSignal) => Promise<void>`。**禁止**在 handler 里直接 fetch 上游——一律走 `requestLanguageChatWithFailover`。
  3. 编排顺序严格按 §4.1；**每次状态变更先写库再 emit**。
  4. 图片提交：`idempotencyKey = \`agent:${assistantMessageId}:${index}\``；`provider/model` 用 `plan.imageProvider/imageModel`；`aspectRatio` 再用 `plan.allowedRatios` 过一遍 `coerceAspectRatio`（模型可能给出模型未启用的比例）；`resolution` 固定 `'1k'`；**不传** `chatTurnId`、`sourceImage`、`mask`、`width/height`。
  5. 提交循环里**必须**区分错误类型：`HttpError.statusCode === 429` → 剩余全标 failed 并 `break`；`503` → 同 429；其他 → 该张标 failed 后 `continue`。`HttpError` 从 `../utils/httpError` 引入，用 `instanceof` 判断。
  6. 轮询：一次 `findMany({where:{id:{in:ids}}})` 批量查；只在状态**变化**时写库 + emit；退出条件=全部 `completed|failed` 或 8min 超时（超时把剩余标 `failed`，`error='生成超时'`）。
  7. `POST /messages` 的 handler **不要**用 `asyncHandler` 包裹整个流程（避免 headers 已发后 `next(err)`）；改为 `try/catch` 内部处理并 `emit('error')`。顶部校验与 `prepareTurn` 可以抛（此时 headers 未发，走 `errorHandler` 返回 JSON，前端在 `streamAgentMessage` 里按非 2xx 处理）。
  8. `app.ts` 在第 237 行 `app.use('/api/image-chat', imageChatRouter);` 之后、第 241 行 `app.use('/api', 404)` **之前**插入 `app.use('/api/agent', agentChatRouter);`，并补 `import { agentChatRouter } from './routes/agentChat';`。
  9. `agentChatRateLimit`：`windowMs: 60*60*1000`，`max` 从 `getSiteConfigValue('agent_chat_rate_limit')` 读取、默认 60，`message: { error: 'Agent 对话太频繁，请稍后再试' }`。
  10. 测试：mock `generateImage` 与 `requestLanguageChatWithFailover`，覆盖 §4.1/4.2/4.3 五个分支；断言"额度 429 后不再提交剩余图片"和"取消后不写 completed"。
- **验收**：`npx vitest run tests/agentChatSubmission.test.ts` 全绿；`curl -N` 手工验证 SSE 帧格式与心跳。

### T03 · 前端 API 与流式读取（P0）

- **涉及文件**：
  - `frontend/src/api/index.ts`（修改：文件末尾追加，**不新建 axios 实例**）
  - `frontend/src/api/agentChatStream.ts`（新增）
  - `frontend/src/hooks/useAgentChat.ts`（新增）
- **依赖**：T02（契约）
- **要点**：
  1. `index.ts` 追加：`AGENT_API_PREFIX = '/api/agent'`、`AgentChatSessionView` / `AgentChatMessageView` / `AgentChatImageView` / `AgentModelCatalog` / `SubmitAgentMessagePayload` 等类型（与后端字段**逐字对齐**）、`getAgentModels()` / `getAgentSessions()` / `createAgentSession()` / `getAgentSession()` / `updateAgentSession()` / `deleteAgentSession()` / `cancelAgentMessage()`，以及常量 `AGENT_MAX_IMAGES_PER_TURN = 4`。命名沿用现有 `getImageChatSessions` 风格。
  2. `agentChatStream.ts` 用 `fetch` + `res.body.getReader()` + `TextDecoder`（`{stream:true}`）；缓冲区按 `\n\n` 切帧，再逐行取 `event:`/`data:`（容忍 `\r\n`）；`ping` 忽略；非 2xx 时 `await res.json()` 取 `error` 抛 `Error`；`401` 时调 `useUserStore.getState().logout()` 并跳 `/login?redirect=...`（axios 拦截器不会对 fetch 生效，必须自己处理）。
  3. `useAgentChat.ts` 用 `useReducer` 管理：`sessions` / `activeSession` / `messages` / `streamState` / `abortController`。`onImage` 按 `index` upsert；`onDelta` 追加到当前 assistant 消息的 `content`；组件卸载或切换会话时 `controller.abort()` 但**不**调 cancel 接口（保留后台继续出图），只有用户点"停止"才调 `cancelAgentMessage`。
  4. 消息去重：`onMeta` 之前先用本地临时 id 渲染乐观消息，`onMeta` 后用真实 id 替换（避免双份）。
- **验收**：`cd frontend && npx tsc --noEmit` 通过；用 Node 脚本或浏览器手工确认 7 种事件（`meta`/`phase`/`delta`/`image`/`done`/`error`/`ping`）都能被对应 callback 收到。

### T04 · 前端页面与组件（P0）

- **涉及文件**：
  - `frontend/src/pages/AgentChatPage.tsx`（新增）
  - `frontend/src/components/agent/AgentSessionList.tsx`（新增）
  - `frontend/src/components/agent/AgentMessageList.tsx`（新增）
  - `frontend/src/components/agent/AgentMessageBubble.tsx`（新增）
  - `frontend/src/components/agent/AgentImageGrid.tsx`（新增）
  - `frontend/src/components/agent/AgentComposer.tsx`（新增）
  - `frontend/src/styles/agent-chat.css`（新增）
  - `frontend/src/main.tsx`（修改：追加 `import './styles/agent-chat.css';`）
- **依赖**：T03
- **要点**：
  1. 布局对照 `ImageChatPage`：左侧会话列表（桌面 sticky 侧栏 / 移动端抽屉）、右侧消息流 + 底部 composer；`min-h-0 flex flex-col` 保证输入区固定、消息区滚动。
  2. 所有颜色只用 `var(--theme-*)` 或语义类（`bg-surface-card`、`border-surface-border`、`text-warm-taupe`、`bg-primary`）；组件类复用 `.card` / `.btn-primary` / `.btn-ghost` / `.input-field` / `.section-title`。**禁止任何 hex/rgb 字面量**，禁止再引入一套主题。
  3. Markdown 渲染复用已装依赖 `streamdown`（参考 `infinite-canvas/components/agent/agent-chat-message.tsx`），**不新增依赖**；流式进行中传 `isAnimating`。
  4. `AgentImageGrid`：1 张=单列大图；2 张=两列；3~4 张=两列网格；占位态用 `animate-pulse` + `.card`；失败态显示 `error` + "重试"（重试=重新发一条只含该 prompt 的消息，不做后端重试接口）；点击用现有 `Dialog` 组件做大图预览。
  5. `AgentComposer`：`textarea` 支持 `Enter` 发送 / `Shift+Enter` 换行、`onPaste` 忽略文件（本模块不收参考图，P0 明确不支持）；流式中发送按钮变"停止"（`Square` 图标）。
  6. 空态引导：4 个示例 prompt 卡片（如"给这款保温杯做一张白底主图""换成秋季露营场景的图"）。
  7. 移动端：`100dvh` + `env(safe-area-inset-bottom)`，不要让 composer 被底部导航遮住（参考 `--image-chat-composer-height` 的做法）。
- **验收**：`npx tsc --noEmit` + `npm run build` 通过；五套主题 × 明暗 2 模式下目视无硬编码色残留（`grep -nE '#[0-9a-fA-F]{3,8}|rgb\(' frontend/src/styles/agent-chat.css` 应无主题外结果）。

### T05 · 导航路由接入 + 联调 + 文档（P0）

- **涉及文件**：
  - `frontend/src/components/layout/AppLayout.tsx`（修改）
  - `frontend/src/App.tsx`（修改）
  - `docs/AGENT_MODULE.md`（新增：接口与运维说明，面向后续维护者）
- **依赖**：T04
- **要点**：
  1. `AppLayout.tsx` 三处改动：① `navItems` 在 `'/image-chat'` 之前插入 `{ to: '/agent', icon: Bot, label: 'AI 助手', group: 'core', permission: 'canUseWorkspace' }`（`Bot` 从 `lucide-react` 引入，加到现有 import 列表的字母序位置）；② `pageTitles` 加 `'/agent': 'AI 助手'`；③ `mobilePrimaryPaths` 加 `'/agent'`。**必须改 `mobilePrimaryPaths`**：它当前是 `['/workspace','/image-chat','/mask-edit','/video','/gallery']`（5 项），加完变 6 项；`studio.css:709` 的 `.voz-mobile-nav` 用 `grid-auto-columns: minmax(0,1fr)`，6 列在 375px 宽屏上每项约 62px，`<Icon size={18}/>` + 11px 中文标签仍可读，**无需改 CSS**，但要在联调时目视确认。
  2. `App.tsx`：`const AgentChatPage = lazy(() => import('./pages/AgentChatPage').then(m => ({ default: m.AgentChatPage })));`；在 `PermissionRoute permission="canUseWorkspace"` 块内加 `<Route path="/agent" element={<AgentChatPage />} />`。
  3. **联调清单**（逐条验证并记录到 `docs/AGENT_MODULE.md`）：`docker compose up -d --build` 后 `curl -s localhost:3001/api/health`；登录后 `GET /api/agent/models` 有语言模型 + 图片模型；发一句话看 SSE 打字机 + 出图；断网/刷新页面后 `GET /sessions/:id` 能复原；取消；额度耗尽（把 `max_daily_gen` 调成 0 验证 429 分支）；删除会话后图仍在画廊；确认图片 5 分钟后**没有**被 `cleanupWasteImages` 清掉（验证 `setImagesKept` 生效）。
  4. `docs/AGENT_MODULE.md`：端点表、SSE 事件表、状态机、`setImagesKept` 保活的必要性、已知限制（下拉模型/比例不落库、已提交任务不可取消、跨进程无事件总线）。
- **验收**：`docker compose up -d --build` 成功；上述联调清单全部打勾；`/agent` 在桌面侧栏与移动端底部导航都能进入。

### 任务依赖图

```mermaid
graph TD
    T01["T01 后端服务层<br/>agentChat.ts · agentChatPrompt.ts · tests"]
    T02["T02 后端编排与路由<br/>agentChatRun · agentChatStream · routes · app.ts"]
    T03["T03 前端 API 与 Hook<br/>api/index · agentChatStream · useAgentChat"]
    T04["T04 前端页面与组件<br/>AgentChatPage + 5 组件 + css"]
    T05["T05 导航路由 + 联调 + 文档<br/>AppLayout · App.tsx · AGENT_MODULE.md"]

    T01 --> T02
    T02 --> T03
    T03 --> T04
    T04 --> T05
```

---

## 6. 依赖包

**不需要新增任何 npm 依赖。** 全部能力复用现有依赖：

| 能力 | 复用 |
| --- | --- |
| SSE 服务端 | Node 原生 `res.write`，无需 `sse-express` 之类 |
| SSE 客户端 | 浏览器原生 `fetch` + `ReadableStream`（`EventSource` 不支持 POST + Authorization 头，故不用） |
| Markdown 渲染 | 已装的 `streamdown@^2.6.0` |
| 图标 | 已装的 `lucide-react@^0.468.0` |
| 语言模型调用 | `services/languageClient.ts` + `languageFailover.ts` |
| 生图 | `services/generation.ts` 的 `generateImage()` |
| 限流 | 已装的 `express-rate-limit@^7.4.1` |
| 校验 | 已装的 `express-validator@^7.2.0` |
| 保活 | `services/imageLifecycle.ts` 的 `setImagesKept()` |
| Markdown 代码高亮等 | 不引入 |

**唯一需要注意的风险**：`compression` 中间件（`app.ts:173`，仅生产环境）会缓冲流。已通过响应头 `Cache-Control: no-transform` 解决（源码 `compression/index.js:315-322` 会据此跳过），**这个头不能少**。

---

## 7. 共享知识（跨文件约定）

### 7.1 命名

| 层 | 约定 |
| --- | --- |
| 后端文件夹 | `backend/src/services/agentChat*.ts`、`backend/src/routes/agentChat.ts` |
| 前端文件夹 | `frontend/src/components/agent/` |
| 路由路径 | `/agent`（页面）、`/api/agent/*`（接口）视图前缀 `Agent*` |
| 常量 | 后端 `AGENT_*` 集中在 `agentChat.ts` 顶部；前端 `AGENT_*` 集中在 `api/index.ts` 末尾 |
| DB 模型 | `AgentChatSession` / `AgentChatMessage` / `AgentChatImage`（已定，勿改） |

### 7.2 必须遵守的既有铁律

1. **生图只能走 `generateImage(request, ipAddress, userId, options)`**。不写任何上游 HTTP 调用。
2. **对外图片 URL 只能走 `imageUrlForAccess()` / `thumbnailUrlForAccess()`**，不拼 `/uploads/...`。
3. **每张 Agent 图必须 `setImagesKept(userId, [id], true)`**，否则 5 分钟后被 `cleanupWasteImages` 删除（见 §1.4）。这是本模块最容易漏、且用户会直接感知到的坑。
4. **提交生图前必须用 `allowedRatios` 兜底比例**，否则比例不被模型支持时 `generateImage()` 会抛 400 整张失败（见 §1.3）。
5. **图片模型列表必须过滤 `textToImage === true`**。只支持 img2img 的模型选到就整轮 400，且用户看到的是"生成失败"而非"选错模型"。
6. **不要新建第二个 axios 实例**。REST 走 `frontend/src/api/index.ts` 里的 `api`；SSE 走 `fetch`。
7. **不要硬编码颜色**。所有样式只用 `--theme-*` 或语义 Tailwind 类（`primary` / `surface` / `surface-card` / `surface-border` / `warm-*`）。
8. **不要修改 Prisma schema**，不要动 `generation.ts` / `generationRunner.ts` / `imageChat.ts` / `imageModelPresets.ts` / `theme/palette.ts`。
9. **注册路由必须在 `app.ts` 的 `app.use('/api', 404)` 之前**。
10. 所有 DB 读写用 `withDatabaseRetry('标签', fn)`；错误用 `HttpError(status, '中文提示')`；路由用 `asyncHandler<UserAuthRequest>`。
11. **SSE 响应头必须带 `Cache-Control: no-cache, no-transform`**。`no-transform` 是 `compression` 中间件跳过压缩的唯一开关（生产环境开启 `compression`），漏了会导致流被整体缓冲、打字机效果消失。

### 7.3 状态机

```
AgentChatMessage.status:
  pending ──(handler 准备完成/SSE 建立)──> streaming
  streaming ──(全部图终态 或 0 图)──> completed
  streaming ──(不可恢复错误)──> failed
  pending|streaming ──(用户取消)──> cancelled
  streaming ──(进程崩溃 >120s 未更新)──> failed   // getSession 自愈

AgentChatImage.status（缓存，展示以 GeneratedImage 为准）:
  pending ──(拿到 generationId)──> running
  running ──(GeneratedImage.completed 且 setImagesKept 已调)──> completed
  pending|running ──(GeneratedImage.failed / 未提交)──> failed
```

### 7.4 前后端字段对齐表（**改一处必须改两处**）

| 概念 | 后端（`services/agentChat.ts`） | 前端（`api/index.ts`） |
| --- | --- | --- |
| 会话 | `AgentChatSessionView` | `AgentChatSessionView` |
| 消息 | `AgentChatMessageView` | `AgentChatMessageView` |
| 图片 | `AgentChatImageView` | `AgentChatImageView` |
| 明细 | `AgentChatSessionDetail` | `AgentChatSessionDetail` |
| 模型目录 | `AgentModelCatalog` | `AgentModelCatalog` |
| 发消息入参 | `SubmitAgentMessageInput` | `SubmitAgentMessagePayload` |
| 消息状态 | `AgentMessageStatus` | `AgentMessageStatus` |
| 图片状态 | `AgentImageStatus` | `AgentImageStatus` |
| trace 项 | `AgentTraceEntry` | `AgentTraceEntry` |
| SSE 事件名 | `AgentSseEvent` | `AgentSseEvent`（同样 7 个值） |

### 7.5 SSE 事件常量放哪

后端：`backend/src/services/agentChatStream.ts` 导出 `AGENT_SSE_EVENTS`（`as const` 元组）+ `AgentSseEvent` 类型；
前端：`frontend/src/api/index.ts` 末尾导出同名 `AgentSseEvent` 类型。**前端不运行时校验事件名，未知事件直接忽略**（向前兼容）。

### 7.6 错误码表

`error` 事件里的 `code`（只有这 5 个）：

| code | HTTP 等价 | 前端展示 |
| --- | --- | --- |
| `quota_exhausted` | 429 | "今日生成额度已用完，已出的图已保留" |
| `queue_unavailable` | 503 | "生成队列暂时不可用，请稍后重试" |
| `model_unavailable` | 502/504 | "语言模型暂时不可用，请重试或换模型" |
| `cancelled` | – | "已取消" |
| `internal` | 500 | "生成失败，请重试" |

单图失败不进 `error` 事件，只走 `image` 事件的 `status='failed'` + `error` 字段；图卡片直接渲染该 `error`（后端已用 `languageChatErrorMessage` 脱敏）。

**路由返回 JSON 时的错误**（SSE 建立前的失败）：沿用全站约定 `{ error: '中文提示', details?: [...] }`，状态码由 `HttpError` 决定（401 / 403 / 404 / 400 / 429 / 500）。

### 7.7 安全

- 会话/消息/图片一律按 `userId` 过滤（`findFirst({ where: { id, userId } })`），越权返回 **404**（不返回 403，避免探测）。
- `error` 事件与 `message.error` 里的上游错误必须经 `languageChatErrorMessage()` 脱敏，禁止回传 apiKey / base64。
- SSE 不额外泄露 `provider` 的 key/url，只回 `selection` 与 `label`。

### 7.8 性能

- 轮询批量查（一次 `findMany` 查全部 id），间隔 1500ms，最多 8 分钟 → 最坏 320 次轻查询，可接受。
- `GET /sessions/:id` 用 `take: 100` 限制消息数（超出时前端提示"仅显示最近 100 条"，P0 不做分页）。
- `listSessions` 最多 50 条，与 imageChat 一致。

---

## 8. 待明确事项

以下均**已自行决定**并说明理由，工程师不要再来回确认；若产品方要改，改这里即可。

| # | 事项 | 决定 | 理由 |
| --- | --- | --- | --- |
| 1 | 真流式 vs 分块流 | **P0 分块流**（§1.2） | 4 协议 + jsonMode 降级 + 渠道故障切换都会因真流式而退化；收益（首字提前 1~2s）远小于风险。代码留了 `onDelta` 扩展点 |
| 2 | 一轮最多几张图 | **4 张** | 单用户日额度默认 50；4 张够"主图+场景+细节"，且不至于一句话烧光 |
| 3 | 绘图模型从哪来 | **请求体传 `imageProvider`/`imageModel`，省略时用 `loadImageToolModels().defaultModel`（即站点 `default_provider/default_model`）**；前端把上次选择存 `localStorage` | Schema 里 `AgentChatSession.provider/model` 按注释是**语言**模型，没有第二组字段装绘图模型；不改 schema 的前提下这是唯一清爽解 |
| 4 | `aspectRatio` / `resolution` 不落库 | 仅当轮生效，`resolution` 固定 `1k` | `AgentChatMessage` 无相应列，且不允许改 schema。副作用：历史消息重放时看不到当年的比例，UI 上不做展示 |
| 5 | 参考图（img2img in chat） | **P0 明确不支持** | `generateImage` 支持 `sourceImage`，但对话里传图的 UI/存储/成本是另一个量级；P1 可加，届时参考图存 `AgentChatImage.prompt` 同级字段或用 `trace` 存 URL |
| 6 | 已提交任务能否取消 | **不能**，只停止轮询与后续提交 | 队列与 provider 均无取消接口；强行标 cancelled 会造成"额度已扣、图却在跑"的不一致。诚实告知用户 |
| 7 | 会话标题 | 取首条用户消息前 40 字，**不用模型生成的标题** | 确定性、零额外解析、不增加 token |
| 8 | 是否接知识库/RAG/联网 | **不接** | 用户明确只要 Open WebUI 的对话核心 |
| 9 | 是否做消息分页/搜索 | P0 不做（`take: 100`） | 单会话超 100 条是低频场景 |
| 10 | 多标签页并发同一会话 | 允许，靠 DB 行锁保证 `position` 不冲突；两轮各自独立 | 与 imageChat 同策略 |
| 11 | 限流维度 | IP 维度 60 次/小时 + 会话 12 图/小时 | `express-rate-limit@7` 自定义 keyGenerator 有 IPv6 校验坑，不冒险；用户级公平性靠图片预算兜底 |
| 12 | 是否需要 `agent_chat_rate_limit` 进管理后台 UI | P0 只读 `siteConfig`，后台 UI 留 P1 | 避免动 `AdminDashboard` 大文件，降低回归面 |

---

## 9. 设计校验（对照工程师实现）

> 校验时间：2026-10-25 13:10 · 校验对象：`backend/src/services/agentChat.ts` / `agentStream.ts` / `agentTools.ts`、`backend/src/routes/agent.ts`、`frontend/src/api/agent.ts` / `pages/AgentPage.tsx` / `store/agentStore.ts`
> 编译状态：`backend` 与 `frontend` 的 `npx tsc --noEmit` 均为 **0 error**。

### 9.0 与本文档 §1 的重大偏离（先读这条）

**§1.2 的 SSE 选型已被推翻，实现按团队指令改为真流式。** 本文档 §1.2 当时选「整段返回 + 服务端分块」；实际实现是 `agentStream.ts` 的 `streamLanguageChat()`：`outboundFetch` 带 `stream:true`（OpenAI 兼容）或 `streamGenerateContent?alt=sse`（Gemini），逐帧解析上游 SSE 的 delta。**以实现为准，§1.2 仅作决策留档。** 降级路径见 §9.1。

其余偏离：

| 项 | 文档原设计 | 实际实现 | 评价 |
| --- | --- | --- | --- |
| 工具调用协议 | JSON 结构化输出（`jsonMode`） | 文本标记块 `<<<IMAGE_GEN {...}>>>` | **更好**。不依赖 provider 的 jsonMode/function calling 一致性，流式下也能增量后一次性解析 |
| SSE 事件 | `meta`/`phase`/`delta`/`image`/`done`/`error`/`ping` | `start`/`delta`/`image`/`image-update`/`done`/`error`（心跳是裸 `: ping`） | 可接受。少了 `phase`（用 delta 前的静默期代替），`image` 拆成 `image`+`image-update` 更清晰 |
| 历史预算 | 12000 字 + 最近 6 条保底 + 首条锚点 | 最近 20 条 / 单条 4000 / 总量 24000，**无首条锚点** | 见 §9.4 问题 4 |
| 消息上限 | 4000 字 | 8000 字 | 无异议 |
| 图片模型 | 请求体传 `imageProvider`/`imageModel` | 服务端 `resolveAgentImageModel()` 取站点默认 | **更好**。省掉前端状态，且必然过滤 `textToImage` |
| 图片保活 | `setImagesKept()` | `updateMany` 直改 `lifecycle='kept'` | **更好**。`setImagesKept` 遇非 completed 会抛错，不适合轮询循环 |

### 9.1 检查点 1：SSE 是否真流式 + 降级路径 ✅ 通过

**是真流式，不是假流式。**

- `agentStream.ts:192` 请求体带 `stream: true`；Gemini 走 `models/{model}:streamGenerateContent?alt=sse`（`:165`）
- `readStream()`（`:238`）用 `response.body.getReader()` + `TextDecoder({stream:true})`，按 `\n\n` 切帧，`deltaFromOpenAiFrame` / `deltaFromGeminiFrame` 分别解析两种协议，逐帧 `onDelta()` 回调
- 半帧留在 `buffer` 里等下次读取（`:256-257`），不会截断多字节中文
- 通过 `outboundFetch` 走统一出站代理（`:366`），**没有绕过代理直连**

**降级路径完整（5 条触发条件，全部有回退）：**

| 触发条件 | 代码位置 | 行为 |
| --- | --- | --- |
| 协议不是 `openai-messages`/`google-gemini`（即 `openai-completions`/`anthropic-messages`） | `:145-147`, `:331` | 直接 `fallbackComplete()` 走一次性 `requestLanguageChat` |
| 连接上游失败/超时 | `:372-378` | `fallbackComplete()` |
| 上游非 2xx | `:381-392` | 脱敏错误信息后 `fallbackComplete()` |
| 上游忽略 `stream:true` 返回完整 JSON（content-type 不是 event-stream） | `:394-405` | `extractNonStreamContent()` 直接取正文，`degraded:true` |
| 3 秒内无增量 / 读到一半中断 | `:353-355` + `:287-294` | 未推过 delta 则 `fallbackComplete()`；**已推过 delta 则抛 502 不补发**（`:414-416`，避免正文重复，这点处理得对） |

降级后 `runAgentTurn`（`agentChat.ts:730-737`）用 `replayChunks(content, 28)` + 18ms 间隔回放 delta，前端体验一致。

**一个真实缺陷（P2，不阻断）：** `fallbackComplete()`（`:311-319`）只在 `resolved.fallbacks?.length` 时才走 `requestLanguageChatWithFailover`，否则直接 `requestLanguageChat`。逻辑上等价（无 fallback 时 failover 本身就是单路），但**代码重复了两套调用**，将来 `languageFailover` 加逻辑（比如重试计数）这里会漏。建议统一都走 `requestLanguageChatWithFailover`。

### 9.2 检查点 2：生图是否走 `generateImage()` 且复用额度/幂等/队列 ✅ 通过

```
grep "generatedImage.create\|reserveGenerationSlot\|enqueueGenerationJob" agentTools.ts agentChat.ts → 空
```

- 唯一入口 `submitAgentImage()`（`agentTools.ts:180`）调 `generateImage({prompt, negPrompt, provider, model, style, width, height, quality, idempotencyKey}, ip, userId)`，**没有另写上游调用**
- **额度**：由 `generateImage` 内部 `reserveGenerationSlot` 预占；失败退额度由 worker 的 `failGeneration()` 事务负责，Agent 层**零补偿代码**（正确）
- **幂等**：`idempotencyKey = \`${messageId}:${position}\``（`:189`），复用了 `GeneratedImage` 的 `[userId, idempotencyKey]` 唯一约束
- **队列**：`generateImage` 内部 `enqueueGenerationJob`，Agent 不碰队列
- **429/503 处理正确**（`agentChat.ts:778-788`）：429→`quota_exhausted` 并 `break`（不再提交剩余），503→`queue_unavailable` 并 `break`，其他 4xx 单张失败后 `continue`
- **模型选择**：`resolveAgentImageModel()` 先 `filter(textToImage)`，只有全站都是 img2img 才回退到全量（`agentTools.ts:124-125`）——这个兜底可接受，但会重新引入 400 风险，见 §9.4 问题 5

**⚠️ 一个必须修的高危 bug（P0）**：`readAgentImageSnapshot()`（`agentTools.ts:268-273`）查 `GeneratedImage` 时**只有 `where: { id: generationId }`，没有 `userId` 过滤**：

```ts
prisma.generatedImage.findUnique({
  where: { id: record.generationId as string },   // ← 缺 userId
  select: GENERATION_STATUS_SELECT,               // ← 含 imageUrl / accessToken
})
```

`generationId` 来自本会话的 `AgentChatImage` 行，正常路径下必然是本人任务，**但缺 `userId` 就失去了纵深防御**：一旦某条 `AgentChatImage` 记录的 `generationId` 被污染（历史数据、将来某个迁移脚本写错、或管理员侧数据操作），就会把别人的 `imageUrl + accessToken` 返回给当前用户，等于绕过私有图访问控制。对照 `routes/generate.ts:206` 的既有写法是 `findUnique({ where: { id, userId } })`，这里应保持一致。

**修法**：`where: { id: record.generationId, userId }`，因此 `readAgentImageSnapshot` 需要新增 `userId` 参数（`agentChat.ts` 的 `messageView`/`pollImages` 两处调用点同步传）。

### 9.3 检查点 3：图片 URL 是否走 `imageUrlForAccess()` ✅ 通过

```
grep "/uploads" agentTools.ts agentChat.ts routes/agent.ts → 空
```

- `agentTools.ts:301-302` 用 `imageUrlForAccess(generation)` / `thumbnailUrlForAccess(generation) || null`
- `agentChat.ts:457-477` 的 `loadImageToolModelsSafe()` 只返回 `{provider, model, label}`，不含任何 URL
- `getAgentSession()` 的图片 URL 全部经由 `messageView()` → `readAgentImageSnapshot()`，是唯一出口
- 前端 `AgentImageGrid.tsx` 无 `/uploads` 拼接，无 hex 颜色（`grep -nE '#[0-9a-fA-F]{3,8}|rgba?\(|hsl\('` 零命中）

**唯一风险**是 §9.2 那个缺 `userId` 的查询——URL 生成方式本身正确，但数据来源的越权校验缺失。

### 9.4 检查点 4：上下文截断 / 取消 / 失败状态机是否闭环 ⚠️ 部分通过，4 个问题

#### 🔴 问题 1（P0，会导致每一轮都被取消）：`req.on('close')` 在请求体读完时就触发，不是客户端断开

`routes/agent.ts:136`：

```ts
req.on('close', () => { controller.abort(); });
```

我写了一个最小复现（express + fetch 读 SSE 流）实测：

```
--- 场景A: 客户端正常读完 ---
  [REQ close] 4 ms, writableEnded= false      ← 请求体读完就触发，早于响应
  [RES close] 6203 ms, writableEnded= true    ← 这才是客户端断开
--- 场景B: 客户端 800ms 后主动断开 ---
  [REQ close] 0 ms, writableEnded= false      ← 同样立刻触发，无法区分
  [RES close] 812 ms, writableEnded= false    ← 真正的中断信号
```

`req` 是 **IncomingMessage（请求体流）**，POST 的 body 被 `express.json()` 读完后它自然结束，`close` 事件在 **3~4ms** 就触发。所以 `controller.abort()` 会在 handler 刚开始执行时就被调用。

后果串联：
1. `abortController.signal` 立刻变 `aborted`
2. `streamLanguageChat()` 一进来 `input.signal?.aborted` 为 true → **`throw new HttpError(499, '请求已取消')`**（`agentStream.ts:335`）
3. `runAgentTurn` catch 到 499 → 走 `aborted` 分支 → 消息标 `cancelled`，推 `done(status:'cancelled')`
4. 用户看到：发什么东西都立刻"已取消"，一张图也出不来

**修法**（改 `routes/agent.ts:134-136`）：

```ts
const controller = new AbortController();
// 用 res 的 close 判断客户端断开；req 的 close 在 body 读完时就触发，不能用。
res.on('close', () => {
  if (!res.writableEnded) controller.abort();
});
```

`res.writableEnded === false` 保证只在"客户端提前断开"时 abort，正常收尾（`sse.close()` → `res.end()`）不会误判。`agentStream.ts` 里已有的 `onRequestClosed()` 辅助函数（`:464-467`）同样监听 `req`，**一处也不要使用它**，应删除或改为监听 `res`。

#### 🟠 问题 2（P1）：`cancel` 与 `send` 的路由路径不匹配，且 `param` 名字对不上

- 后端定义 `agentRouter.post('/messages/:id/cancel', ...)`（`routes/agent.ts:148`）→ 实际路径 `/api/agent/messages/:id/cancel`，**没有 session 段**
- 但 `messageId = param('messageId')`（`:33`）校验的是 `messageId`，而路由声明的是 `:id` → express-validator 校验的字段不存在，`isUUID()` 对 `undefined` 会失败，**这个端点永远返回 400**
- 且与 `POST /sessions/:id/messages` 风格不一致（其他端点都是 session 嵌套）

**修法**：路由改成 `/sessions/:id/messages/:messageId/cancel`，`sessionId` + `messageId` 两个 `param` 都校验；`cancelAgentMessage` 里已用 `session: { userId }` 做归属校验，`sessionId` 可以顺便加进 `where`。

#### 🟠 问题 3（P1）：`loadHistory` 排除了 `failed` 状态，模型看不到自己上一轮没答上来

`agentChat.ts:503`：

```ts
status: { in: ['completed', 'cancelled'] }   // ← 缺 'failed'
```

`failed` 的 assistant 消息 `content` 通常非空（`finalizeMessage` 会写入已流出的部分），把它排除会导致：用户说"你刚才那两张图再出一遍"，模型因为看不到上一轮而无法理解"那两张"。而 `buildContext` 旧版本里是含 `failed` 的。

**修法**：`status: { in: ['completed', 'failed', 'cancelled'] }`，并在 `content` 为空时跳过（现有 `.filter(content.trim().length > 0)` 已覆盖）。

#### 🟡 问题 4（P2）：没有"首条消息锚点"，长会话会丢掉原始需求

`buildAgentMessages`（`:142-163`）从最新往回取，303 行预算用尽就 `break`，**没有强制保留首条 user 消息**。长会话里用户最初说的"我要给这款保温杯做秋季新品图"会被滚掉，模型后面就开始瞎猜。

**修法**：在 `kept` 组装完后，若 `kept[0].role === 'assistant'` 或首条 user 消息已丢失，把 `history` 里第一条 user 消息（截 300 字）插到最前，并插一条 `assistant: （省略中间 N 轮）` 占位。

#### 🟡 问题 5（P2）：`resolveAgentImageModel` 的兜底会重新引入 400

`agentTools.ts:124-125`：

```ts
const usable = models.filter(model => model.textToImage);
const pool = usable.length > 0 ? usable : models;   // ← 全站无 txt2img 时退回全量
```

全站只配了 img2img 模型时会选中它，然后 `generateImage` 的 ratio 模式必然 400，用户看到的是"生成失败"而不是"没配文生图模型"。

**修法**：删掉 `pool` 兜底，`usable.length === 0` 时直接抛 `HttpError(400, '管理员还没有配置支持文生图的绘图模型…')`。宁可给出准确提示，也不要让小概率配置走到必然失败的路径。

#### ✅ 状态机闭环本身是好的

- **消息**：`pending → streaming → completed | failed | cancelled`，`finalizeMessage` 在每条分支都写终态（`:723`/`:794`/`:818`/`:841`/`:846`），`finally` 里 `unregisterActiveRun` + `sse.close()`
- **孤儿自愈**：`reconcileStaleMessages()`（`:412-428`）在 `GET /sessions/:id` 时把超过 10 分钟仍 `streaming` 的消息标 `failed`，且把没有 `generationId` 的 `pending` 图同步标 `failed` —— **不会留下永远转圈的消息**
- **取消幂等**：`cancelAgentMessage`（`:859-881`）对已终态直接返回，不重复写
- **断连不中止本轮**：`context.isClosed()` 只让 emit 变空操作，库里的状态机照常走完（`pollImages` 的 `while` 条件同时看 `signal.aborted` 和 `context.isClosed()`）—— 符合设计意图

### 9.5 其它发现

| # | 级别 | 问题 | 位置 |
| --- | --- | --- | --- |
| 6 | P2 | `fetch` 路径没有 401 处理。axios 拦截器对 `fetch` 不生效，token 过期时 SSE 请求收到 401 JSON，前端只显示"请求失败 (HTTP 401)"而不跳登录页 | `frontend/src/api/agent.ts:258-260` |
| 7 | P2 | `agentChat.ts:24` 有一行 `} from './agentTools';import type { Response } from 'express';` —— import 挤在同一行，可读性问题，`lint` 可能报 | `services/agentChat.ts:24` |
| 8 | P2 | 会话标题 `deriveTitle` 是"首条用户消息前 24 字"，但实际用的是 `text.replace(/\s+/g,' ').slice(0,30)`（`agentChat.ts:550`），两处不一致且后者没做省略号 | `:550` |
| 9 | P3 | `AGENT_MAX_IMAGES_PER_SESSION_LIST = 50` 这个名字是"会话列表上限"，语义与名字不符（看起来像图片上限） | `:47` |
| 10 | P3 | `estimate`：`pollImages` 每 2s 对每张图各查一次 DB（`readAgentImageSnapshot` 单条查询）。4 张图 × 5 分钟 = 600 次查询。可改成一次 `findMany({where:{id:{in:ids}}})` 批量查 | `agentChat.ts:601-614` |
| 11 | P3 | 单进程 `activeRuns` Map 做取消登记（`:171`）。`compose.yaml` 目前是单实例，够用；多实例部署会失效，注释里已写明 | `:167-179` |

### 9.6 结论与修复优先级

| 级别 | 数量 | 内容 |
| --- | --- | --- |
| **P0 必须修（否则功能不可用/有越权风险）** | 2 | ① `req.on('close')` 导致每轮立刻 499 取消；② `readAgentImageSnapshot` 缺 `userId` 过滤 |
| **P1 建议修（影响正确性/一致性）** | 2 | ③ cancel 路由 `:id` vs `param('messageId')` 不匹配导致端点 400；④ `loadHistory` 漏 `failed` |
| **P2 可延后** | 4 | ⑤ 绘图模型兜底、⑥ 首条锚点、⑦ fetch 401、⑧ import 行/标题不一致 |
| **P3 优化项** | 3 | 轮询批量化、常量命名、多实例取消 |

**P0-① 是一切的前提**：不修的话前端接上去每一轮都是"已取消"，联调完全无法进行。这个必须先修再谈联调。

已通过的三项：真流式 + 5 条降级路径（✅）、生图复用 `generateImage` 且零绕过（✅）、URL 全走 `imageUrlForAccess`（✅）。

---

### 9.7 第二轮校验（工程师修复后复核）

> 复核时间：2026-10-25 13:40 · 方式：磁盘代码逐条核对 + 容器内运行时验证（Postgres 在 `127.0.0.1:5433`、app 在 `3001`，均 healthy）

#### 工程师修复确认（全部已在磁盘核实）

| 项 | 状态 | 核实证据 |
| --- | --- | --- |
| P0 `userId` 过滤 | ✅ **已修（且改为必填）** | `agentTools.ts:342` `ownerUserId: string` 必填；`:349` `where: { id: { in: generationIds }, userId: ownerUserId }`；`agentChat.ts:413` / `:639` 两个调用点均已传 |
| 单条/批量双实现合并 | ✅ **已合并** | 只剩 `readAgentImageSnapshots`（`agentTools.ts:331`），单条版已删，无 `readAgentImageSnapshot` 残留调用 |
| P1 cancel 路由 | ✅ **已修** | `routes/agent.ts:159` `'/sessions/:id/messages/:messageId/cancel'`，`sessionId` + `messageId` 双 validator 已挂 |
| P1 `loadHistory` 漏 failed | ✅ **已修** | `agentChat.ts:534` `status: { in: ['completed', 'failed', 'cancelled'] }` |
| P2 img2img 兜底 | ✅ **已删** | `agentTools.ts:205-207` `usable.length === 0` 直接 400，无 `pool` 回退 |
| P2 首条锚点 | ✅ **已加** | 存在 `AGENT_ANCHOR_CHAR_LIMIT` |
| P3 轮询批量化 | ✅ **已改** | 改为 `findMany({ id: { in: generationIds } })` + `byId` Map 分发 |
| P3 常量改名 | ✅ **已改** | 无 `AGENT_MAX_IMAGES_PER_SESSION_LIST` |
| P3 `activeRuns` | ✅ 保持 | 单实例可用，注释已写明 |

**我先前的两条判断有误，在此更正**（工程师的反驳是对的）：

1. **P0 我引的是旧快照。** 我读 `agentTools.ts` 时看到的是 `findUnique({ where: { id } })`，但工程师在我审查前已改为带 `userId` 的 `findFirst`。我那条 P0 在他当时的状态下已不成立。不过"改为必填"这个加固确实有价值——可选参数会在将来新增调用点时静默失效。**教训：我应该在同一时刻重新 `grep` 再断言，而不是复用几分钟前的读取结果。**

2. **限流挂载我一度怀疑错。** 我实测看到 `RateLimit-Policy: 60;w=3600` 时以为他用了 `generateRateLimit`（绘图限流）。实际核查 `rateLimits.ts:55-64` 是独立的 `agentChatRateLimit`，从 `agent_chat_rate_limit` 站点配置读、默认 60 —— **完全符合 §3.3 的设计要求，是我误判。**

3. **标题不一致我确认不存在。** 全库只有 `agentChat.ts:584` 一处 `slice(0, 30)`，无 `deriveTitle`、无 `slice(0, 24)`。我先前读到的 `deriveTitle` 来自中间态版本，已消失。

#### 🔴 新发现的真实缺陷（P1，本轮唯一未修项）

**纯文字对话被"未配置绘图模型"硬阻断。**

`prepareAgentTurn`（`agentChat.ts:564`）在**每次**发消息时无条件调用 `resolveAgentImageModel()`：

```ts
const imageModel = await resolveAgentImageModel();   // ← 无条件，早于模型调用
```

而 `resolveAgentImageModel()`（`agentTools.ts:199-207`）在无文生图模型时**抛 400**。因为 `prepareAgentTurn` 是 `POST /messages` 的必经步骤（`routes/agent.ts:127`），结果是：

> **管理员没配好绘图模型时，用户连"你好，你能做什么"都发不出去**，直接收到 `400 管理员还没有配置可用的绘图模型`。

这违反了 §8 待明确事项 #1 的前提，也违背产品常识——对话能力不该被出图能力的配置状态绑死。语言模型和绘图模型是两套独立配置（`loadLanguageModelConfig` vs `loadImageToolModels`），前者可用时纯文字对话就应该可用。

**实测证据**：当前环境 `ApiConfig` 表为空（0 rows），`GET /api/agent/sessions` 返回 200 `{"items":[]}`（正常），但 `POST /api/agent/sessions` 直接 400 报"未配置语言模型"——说明在没有配置时整条链路完全不可达，与"文字对话应可用"的预期不符。

**修法**：把绘图模型解析改成**惰性 + 容错**，只在实际要出图时才要求它。

```ts
// AgentTurnPlan 里改成可空
imageProvider: string | null;
imageModel: string | null;
imageModelError: string | null;   // 记住为什么没有

// prepareAgentTurn 里
let imageProvider: string | null = null;
let imageModel: string | null = null;
let imageModelError: string | null = null;
try {
  const choice = await resolveAgentImageModel();
  imageProvider = choice.provider;
  imageModel = choice.model;
} catch (error) {
  // 不影响本轮对话；等模型真的要求出图时再报给用户
  imageModelError = error instanceof HttpError ? error.message : '绘图模型不可用';
}
return { ..., imageProvider, imageModel, imageModelError };
```

`runAgentTurn` 提交图片前判断：

```ts
if (parsed.images.length > 0 && (!plan.imageProvider || !plan.imageModel)) {
  // 模型要求出图但没得用：把文字照常交付，出图部分给明确提示
  imageError = { code: 'image_model_unavailable', message: plan.imageModelError ?? '绘图模型不可用' };
} else {
  // …原有提交循环
}
```

这样：① 文字对话永远可用；② 模型真要求出图时才提示"绘图模型没配好"，用户知道该找管理员；③ 不静默吞错。

#### 验证结论

| 维度 | 结果 |
| --- | --- |
| `backend tsc --noEmit` | ✅ 0 error |
| `frontend tsc --noEmit` | ✅ 0 error |
| `vitest run tests/agent*.test.ts` | ✅ 24 passed（`agentSkills` 11 + `agentTools` 13） |
| 容器内代码版本 | ✅ `dist/services/agentStream.js` 含 `abortOnClientDisconnect`（13:35 构建），是最新 |
| 鉴权 | ✅ 无 token → 401；有 token → 200 |
| 参数校验 | ✅ 非 UUID → 400 且 `details` 结构正确 |
| 会话列表 | ✅ `GET /sessions` → 200 `{"items":[]}` |
| **端到端出图** | ❌ **无法验证**：`ApiConfig` 表 0 行、`text_model_api_key` 等全为空，环境无可用上游。这**不是代码缺陷**，是环境未配置 |

**关于"本机无 PostgreSQL"**：工程师的判断不准确。Postgres 一直在跑，只是映射在 **`127.0.0.1:5433`** 而非 5432（`compose.yaml` 的 `POSTGRES_PORT`）。app 容器 healthy，`/api/agent/models` 可访问。所以端到端链路是**可测的**，卡点是**没有配置任何上游模型**，不是没有数据库有。建议后续在有 provider 凭据的环境补测：真实出图、取消、断连后重连、额度耗尽。

#### 修复优先级

| 级别 | 项 |
| --- | --- |
| **P1 必修** | 纯文字对话被绘图模型阻断（§9.7）——这是**产品级阻断**，管理员没配绘图模型时整个功能不可用 |
| 其余 | 全部已修，无需再动 |

---

### 9.8 P1 阻断修复验证（第三轮 · 实测通过）

> 验证时间：2026-10-25 13:49 · 环境：容器 `ai-drawing-platform-app-1`（新镜像，`dist/services/agentChat.js` 13:44:04 构建、含 `imageModelError` 4 处命中）、Postgres `127.0.0.1:5433`
> 验证目标：`POST /sessions/:id/messages` 在**没有绘图模型**时返回 200 而非 400

#### 修复内容确认（源码 + 编译产物双验证）

`agentChat.ts:577-583`：

```ts
let imageModel: AgentImageModelChoice | null = null;
let imageModelError = '';
try {
  imageModel = await resolveAgentImageModel();
} catch (error) {
  imageModelError = error instanceof Error && error.message ? error.message : '绘图模型未配置';
}
```

`AgentTurnPlan.imageProvider / imageModel` 改为可空，新增 `imageModelError: string`（`:528`）。
`runAgentTurn:843` 只在确实要出图时才把 `plan.imageModelError` 作为提示追加到正文。

#### 验证配置（唯一变量：有语言模型、无绘图模型）

```sql
ApiConfig: id='agent-verify-llm', provider='custom-llmonly01', isActive=true,
           apiProtocol='openai-messages', models='["gpt-4o-mini"]',
           capabilities='{"gpt-4o-mini":{"text":true}}'   -- 只有 text，没有 textToImage
```

`capabilities` 无 `textToImage`，`loadImageToolModels()` 返回 0 个可出图模型 → `resolveAgentImageModel()` 必抛 400。**这正是验证条件。**

#### 实测结果

| 步骤 | 结果 |
| --- | --- |
| `POST /api/agent/sessions` | **201**，返回 `provider: custom-llmonly01::gpt-4o-mini` |
| `POST /api/agent/sessions/:id/messages` | **HTTP 200** + `Content-Type: text/event-stream; charset=utf-8` ✅ **不再是 400** |
| SSE 事件序列 | `start` → `error` → `done`（顺序正确，无悬挂） |
| 上游 401（假 key，预期） | `error {code:'model_unavailable', message:'语言模型暂时不可用（HTTP 401），请稍后重试'}` |
| 消息落库 | user=`completed` / assistant=`failed`，两者 `completedAt` 均非空 |
| **全库 streaming/pending 悬挂数** | **0** ✅ 状态机完整闭环 |

**结论：P1 阻断已解除。** 绘图模型缺失不再拦截请求——请求正常进入流式链路，失败原因是语言模型 key 无效（预期），而非配置缺失。

#### 附带确认

- 前端接入完整：`App.tsx:65` 路由、`AppLayout.tsx:47` navItems、`:73` pageTitles、`:61` mobilePrimaryPaths 四处齐全
- `AgentPage.tsx` / `agentStore.ts` 均存在
- 验证数据已清理（`ApiConfig` 恢复 0 行，`AgentChatSession` 清空），未污染环境

#### 环境观察（已溯源，非冲突）

验证过程中 `ApiConfig` 表在 13:44 有 1 行、13:47 归零。经 team-lead 确认，**这 1 行正是他 13:42 插入、13:47 清理的 `agent-verify-llm`**，我观察到的变化落在他的插入→清理窗口内，不是多人互相覆盖。

为完成本人的验证，我用容器内 `dist/utils/apiKeyCrypto.js` 生成合法加密 key 重建了同名配置，测完即删除。当前 `ApiConfig` 为 0 行、`AgentChatSession` 已清空，未留脏数据。

**遗留教训**：多人在同一库做验证时，配置类共享资源（`ApiConfig` / `siteConfig`）需要先声明占用窗口，否则容易把"别人正在用"误判为"我的配置失效了"。本轮已确认双方各自操作、无实际冲突。

#### 仍未验证（需真实 provider，已列为已知限制）

真实出图 / 取消 / 断连重连 / 额度耗尽 —— 本环境无有效上游凭据，四项均无法验证。代码路径已通过静态审查（§9.1–9.4），但缺运行时证据。
