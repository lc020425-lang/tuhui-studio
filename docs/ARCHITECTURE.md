# 图绘 TUHUI：系统架构

本文描述 2026-10-26 源码快照的实际运行结构。功能是否对外可用，以 `backend/src/app.ts` 的路由挂载和 `frontend/src/App.tsx` 的页面入口为准；数据库中的历史表、兼容导出和旧设计稿不代表现行功能。

**后续架构变更：** 图片使用共享素材和分批对账，视频新增后台恢复，Agent 使用分页和增量事件；本页为历史快照，当前行为见[架构修复与上线核对](ARCHITECTURE_REPAIR_2026-11-18.md)。

## 系统组成

项目采用 React 前端、Express API、独立图片 Worker、PostgreSQL 与 Redis。生产 Compose 使用同一个应用镜像分别启动 API 和 Worker；API 可通过 `FRONTEND_DIST_DIR` 同时提供前端构建产物。

```mermaid
flowchart TD
  UI["React 工作台 / Agent / 管理后台"] --> API["Express API"]
  API --> DB["PostgreSQL / Prisma"]
  API --> Redis["Redis / BullMQ / 通知"]
  Redis --> Worker["图片 Worker"]
  Worker --> DB
  Worker --> Models["已配置的图片供应商"]
  API --> Language["语言模型 / 视频供应商"]
  API --> Media["持久化媒体与私有附件"]
  Worker --> Media
```

| 组件 | 入口或目录 | 职责 |
| --- | --- | --- |
| 前端 | `frontend/src/App.tsx` | 页面路由、登录、模块权限、主题和懒加载 |
| API 进程 | `backend/src/server.ts`、`app.ts` | 环境校验、路由、鉴权、任务提交、媒体访问与 Agent 运行 |
| 图片 Worker | `backend/src/worker.ts`、`src/queue/` | 图片任务消费、重试、心跳、并发同步、丢失任务补偿 |
| 业务服务 | `backend/src/services/` | 生成任务、配额、供应商、画廊、提示词、附件与 Agent |
| PostgreSQL | `backend/prisma/schema.prisma` | 用户、配置、任务、会话、配额及最终状态 |
| Redis | `src/queue/`、`services/agent/events.ts` | BullMQ 调度、全局图片并发、进程间提示事件 |
| 部署 | `Dockerfile`、`compose.yaml` | 数据库、Redis、迁移门禁、API、Worker 与持久卷 |

开发入口、运行命令和环境配置见项目 README 与部署文档。

## 当前页面与功能边界

| 入口 | 当前行为 |
| --- | --- |
| `/workspace` | 图片生成工作台，支持已配置模型的文生图、图生图及对应输出选项 |
| `/agent` | 有持久化会话的作图 Agent，语言回复与图片任务分别管理 |
| `/mask-edit` | 蒙版编辑，实际支持方式受所选模型能力和参数校验限制 |
| `/video` | 视频生成，支持的模式取决于供应商配置 |
| `/image-compress` | 图片压缩工具 |
| `/gallery` | 画廊、分组及收藏；个人保留素材另有 `/api/gallery/assets` 接口 |
| `/admin/dashboard`、`/platform-admin` | 管理后台及平台配置，需要管理员身份 |
| 大肥鱼悬浮组件 | 前端桌宠交互与独立的 `/api/companion` 聊天服务 |

`/image-chat/*`、`/canvas/*`、`/asset-library/*`、`/inspiration/*` 不再保留前端路由；`/product-suite` 重定向到图片压缩页。部分电商提示词、套图预设和套图包 API 仍被挂载，但不应据此宣称上述独立页面仍存在。

## 图片生成链路

1. `/api/generate` 校验用户、模块权限、供应商与模型能力、图片格式及输出参数。新提交固定在服务端执行，不把供应商请求交给浏览器。
2. `services/generation.ts` 先检查可用 Worker，再在数据库事务中预占用户/站点当日额度并创建 `GeneratedImage`。完整任务参数保存在 `jobPayload` 中。
3. Redis 队列 `generation` 只接收 `generationId` 和 `schemaVersion`。同一任务 ID 作为 BullMQ `jobId`，避免重复入队；提交接口返回任务 ID 和 `pending: true`。
4. Worker 从数据库读取任务，调用 `generationRunner.ts` 与对应供应商适配器，保存原图和缩略图，并更新数据库状态。前端通过任务状态接口或 Agent 会话事件获取结果。
5. 可重试失败默认最多尝试 2 次，指数退避基础间隔 5 秒；不可恢复错误直接结束。最终失败由幂等补偿逻辑释放预占额度。
6. Worker 启动及每 15 秒刷新配置时执行任务协调，处理数据库有待运行任务而队列条目缺失等情况。最终状态以 PostgreSQL 为准。

图片任务状态为 `pending → running → completed / failed`。图片保存生命周期另由 `active / kept / discarded` 表示，不能与执行状态混用。Agent 来源图片会进入既有保留机制；清理行为见 `services/imageLifecycle.ts` 与维护文档。

`idempotencyKey` 按用户建立唯一约束。使用同一键重试会返回原任务；调用方应为新的业务请求生成新键。图片并发上限存储在 Redis 中，由所有图片 Worker 共享；API 中的提示词、视觉分析等 AI 并发槽位按 API 进程管理。

## Agent 与附件

当前 Agent 实现在 `backend/src/services/agent/`，`agentChat.ts`、`agentStream.ts`、`agentTools.ts` 是兼容导出。它不是历史 `AgentRun / AgentShot` 电商流水线。

- 用户消息按会话归属校验，事务分配消息位置；可选 UUID `requestId` 用于同一会话内幂等提交。相同键携带不同正文会冲突。
- 语言模型流经 OpenAI、Gemini 或 Anthropic 协议适配器归一处理；无法使用原生流时按实现降级。当前上下文有历史条数和字符预算，不承诺无限会话记忆。
- 模型输出中有效的 `<<<IMAGE_GEN {json} >>>` 标记会解析为生图请求，一轮最多 4 张，每张提示词最多 1000 字。实际生图仍调用统一 `generateImage()`，复用配额、队列、画廊和文件保存逻辑。
- `AgentChatImage` 提供消息中的图片占位；图片最终状态以关联的 `GeneratedImage` 为准，详情读取可修复提交成功但占位关联尚未写回的窗口。
- 文字 SSE 的 `done` 表示文本与任务提交结束，图片可能仍在生成。会话级 SSE 继续发送图片快照；断连后通过详情补偿，不保证逐事件重放。
- 浏览器刷新或连接断开不会取消 Agent 轮次。显式取消先落库，再通过本地中断、Redis 通知和数据库检查传递；已提交的图片任务继续按队列生命周期执行。
- 运行租约、周期恢复和启动对账负责把无法安全续传的文本轮次收敛到失败或取消，避免自动重放付费请求。

`ChatAttachment` 支持 JPG/JPEG、PNG、WebP、PDF、DOCX、TXT、MD、CSV、JSON；单文件最多 8 MiB，每条消息最多 4 个附件。文档提取最多 24000 字符，PDF 最多 30 页，扫描件不自动 OCR。用户附件空间限制为 250 MiB；图片进入语言上下文还需要语言模型配置了看图能力。

附件以原始二进制上传，存储于 `CHAT_ATTACHMENT_DIR`，默认是图片上传目录同级的 `chat-attachments`。附件目录必须位于公开上传目录之外，只能通过鉴权接口按归属读取。大肥鱼聊天与 Agent 共用附件能力，但大肥鱼 SSE 断开会中断本次回复，其生命周期不同于 Agent。

## 数据模型

| 模型组 | 当前用途 |
| --- | --- |
| `Admin`、`User` | 管理员、普通用户、账号状态、模块权限、会话版本与用户绘图密钥 |
| `ApiConfig`、`SiteConfig` | 供应商、模型、协议、默认设置、站点参数及加密后的敏感配置 |
| `GeneratedImage` | 图片任务的持久化参数、执行状态、访问控制与保存生命周期 |
| `GeneratedVideo` | 视频任务、远端任务标识、轮询状态与本地结果 |
| `UserDailyGenerationQuota`、`DailyGenerationQuota`、`UsageStat` | 用户/站点当日额度、用量统计 |
| `GalleryGroup`、`GalleryFavorite` | 画廊分组与按用户收藏 |
| `AgentChatSession`、`AgentChatMessage`、`AgentChatImage` | 当前 Agent 会话、轮次与图片占位 |
| `ChatAttachment` | 私有附件元数据与提取文本 |
| `AgentSkill`、`ProductSuitePreset`、`ProductCategoryPreset`、`CommercePlatform` | 技能规则、套图预设与电商平台配置 |
| `Feedback` | 用户反馈 |

Schema 还保留 `Creative*`、`ProductProject`、`CreationScheme`、`AgentRun / AgentShot`、`ImageChat*`、`LogicalModel*` 等表，以及部分相关服务或迁移。它们不是判断当前对外入口的依据；项目和方案路由已删除，删除账号时仍会移交这些历史记录。

## 鉴权与媒体访问

普通接口使用 `Authorization: Bearer <token>`。用户 JWT 包含 `userId`、`tokenType: user`、`tokenVersion`，管理员 JWT 使用 `adminId`、`tokenVersion`；中间件查库核验账号和版本，二者不能互换。统一登录对管理员可同时返回用户和管理员 token；账号创建由管理员完成，当前没有公开注册入口。

部署级 `APP_EDITION` 缺省 `team`。`personal` 进一步要求真实账号匹配站点拥有者，登录和后续会话校验都执行该限制；个人画廊仅按拥有者取图。它复用原账号模型，不新增租户或空间实体，详见[个人版与团队版](PERSONAL_TEAM.md)。

模块权限由 `canUseWorkspace`、`canUseProductTools`、`canUseProductSuite`、`canUseGallery`、`canUseSharedPresets` 控制，具体接口以对应路由中间件为准。公开配置接口只返回允许公开的配置字段。

图片与缩略图通过 `/uploads` 的数据库感知中间件访问；私有图片使用生成的 `access_token`，丢弃图片不可继续访问。视频通过 `/videos` 的令牌校验读取。附件使用 Bearer 鉴权，不能按公开静态目录直接获取。

## 部署与运行约束

根 `compose.yaml` 依次启动 PostgreSQL、Redis、一次性 `migrate` 服务，再启动 API 与 Worker；迁移失败时后两者不会启动。API/Worker 使用同一镜像并共享 `app-data`，数据库和 Redis 分别有自己的持久卷。

图片、视频、日志和私有附件默认位于 `/data` 下。备份应同时考虑数据库、媒体、Redis 状态、环境配置与加密密钥；只保存源码不能恢复账号和作品。

视频当前经 API 直接调用供应商并保存远端任务状态，由视频接口刷新/下载结果，并非由图片 BullMQ Worker 执行。API 启动会处理部分重启中断的视频记录，不能将图片队列的重试与恢复保证直接套用到视频。

API 多实例需要共享数据库和 Redis。Agent 通知不是持久事件日志；Redis 数据库索引也不隔离 Pub/Sub，独立环境需要正确配置隔离。进程退出会执行排空和清理；维护流程及现有细节见 [Agent 运行框架](AGENT_RUNTIME.md)、[队列迁移说明](QUEUE_MIGRATION.md) 与 [Docker 部署](DOCKER_DEPLOY.md)。

## 历史能力说明

- 连续改图 `/api/image-chat` 已从应用入口移除，保留表只用于历史数据。
- 模型路由管理 `/api/config/admin/routing` 返回 404；新图片提交拒绝 `provider: logical`，应直接选择已配置供应商模型。相关历史代码和表仍存在，不应当作当前图片入口。
- 源码包保留旧设计稿、历史变更记录及本地路径；其中的验收描述不等于本次环境已完成相同测试。
- 第三方桌宠动画、字体等素材保留其原始许可；素材存在不意味着整个项目已经采用相同许可证。
