# 图绘 TUHUI：API 概览

本文按 2026-10-26 源码快照中的 `backend/src/app.ts` 与路由实现编写，覆盖主要对接入口，不是完整 OpenAPI 契约。字段细节以对应 `backend/src/routes/` 和前端 `frontend/src/api/` 为准。

默认本地服务地址为 `http://127.0.0.1:3001`；路径均相对于服务根地址。响应一般为 JSON，聊天流使用 SSE，附件上传使用原始二进制。

## 身份与权限

| 标记 | 要求 |
| --- | --- |
| 公开 | 不要求 Bearer token，可能仍受维护模式或限流影响 |
| 用户 | `Authorization: Bearer <用户 token>`，校验账号有效与会话版本 |
| 管理员 | `Authorization: Bearer <管理员 token>`，与用户 token 不通用 |
| 工作台 | 用户身份及 `canUseWorkspace` |
| 画廊 | 用户身份及 `canUseGallery` |
| 生图权限 | 用户身份及 `canUseWorkspace`、`canUseProductSuite` 中至少一项 |

管理员账号可通过统一用户登录获取 `token` 和 `adminToken`；普通用户仅获取用户 token。用户账号由管理员创建，没有公开注册接口。修改密码后会提升 `tokenVersion`，需要重新登录。

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| POST | `/api/user-auth/login` | 公开 | 统一登录，正文含 `username`、`password` |
| GET | `/api/user-auth/me` | 用户 | 当前资料、模块权限及用户/站点额度 |
| PATCH | `/api/user-auth/profile` | 用户 | 更新 `displayName`、`email` |
| POST | `/api/user-auth/change-password` | 用户 | 正文含 `currentPassword`、`newPassword` |
| POST | `/api/auth/login` | 公开 | 管理员专用登录入口 |
| POST | `/api/auth/change-password` | 管理员 | 管理员修改密码 |

## 发现配置与运行状态

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| GET | `/api/config/site` | 公开 | 站点名、描述、默认模型、公告、`infinite_canvas_enabled` / `infinite_canvas_url` 及 `app_edition` / `edition_label` / `team_name`；不返回拥有者用户名或凭据 |
| GET | `/api/config/catalog` | 公开 | 统一模型目录（Schema v1），含语言/图片/视频已启用供应商、比例/画质预设与目录签名 `revision` |
| GET | `/api/config/providers` | 公开 | 已启用供应商的公开模型信息，不返回密钥 |
| GET | `/api/config/providers/image` | 公开 | 可用图片供应商与模型能力 |
| GET | `/api/config/providers/video` | 公开 | 可用视频供应商与模型能力 |
| GET | `/api/health` | 用户/管理员，或直接本机回环请求 | 健康信息；降级时返回 503（经 Docker 端口转发访问时需携带 Bearer token） |
| GET | `/api/runtime-status` | 用户/管理员，或直接本机回环请求 | 运行与队列状态 |
| GET | `/api/maintenance-status` | 公开 | 当前维护与排空状态 |
| GET | `/api/network/entry-points` | 用户且来自本机回环 | 可用访问入口信息 |

生产环境反向代理应正确配置 `TRUST_PROXY` 与 CORS。健康接口的回环豁免只适用于未携带转发头的直接回环连接。

## 图片任务

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| POST | `/api/generate` | 生图权限 | 提交单张图片任务 |
| GET | `/api/generate/status/:id` | 生图权限、本人任务 | 获取状态、结果 URL 与安全诊断信息 |
| GET | `/api/generate/by-idempotency/:key` | 生图权限 | 按本人幂等键找回任务 ID |
| POST | `/api/generate/:id/viewed` | 生图权限 | 首次可见耗时上报，正文 `firstViewMs` |
| POST | `/api/generate/:id/keep` | 生图权限 | 更新单张保留状态，正文 `keep` |
| POST | `/api/generate/keep` | 生图权限 | 批量保留，正文 `ids`（1–50 个）、`keep` |

提交必须提供 `prompt`、`provider`、`model`。`prompt` 长度为 1–4000 字符；`provider`、`model` 从已配置目录选择，不能使用已移除的图片逻辑路由。

常用可选项：

| 字段 | 说明 |
| --- | --- |
| `negPrompt` | 负向提示词，最多 2000 字符 |
| `aspectRatio` / `customAspectRatio` | 两者互斥；使用所选模型允许的比例 |
| `resolution` | `1k`、`2k`、`4k`，是否支持由模型预设决定 |
| `quality` | `low`、`medium`、`high`、`standard`、`hd`，须符合模型配置 |
| `width`、`height` | 旧尺寸模式，必须是路由与模型允许的组合 |
| `sourceImage` | PNG/JPEG/WebP/GIF 的 base64 data URI；图生图需要模型支持 |
| `mask`、`maskMode` | PNG 蒙版；模式为 `native` 或 `guided`，需要原图及相应能力 |
| `style`、`strength`、`seed` | 风格/强度/随机种子，按模型能力与参数模式校验 |
| `limitFileSize` | 图片文件大小约束开关，布尔值 |
| `idempotencyKey` | 最多 128 字符，同用户同键返回原任务；也可传 `Idempotency-Key` 请求头 |

`/api/generate` JSON 请求体上限为 24 MiB；`sourceImage` 自身还有约 14 MiB base64 字符串限制，不能把请求体上限当成单图限制。

以下示例中的模型名需替换为后台已启用的真实模型：

```sh
curl http://127.0.0.1:3001/api/generate \
  -H 'Authorization: Bearer <用户 token>' \
  -H 'Content-Type: application/json' \
  -d '{"prompt":"白色背景上的产品摄影","provider":"openai","model":"<已配置模型>","idempotencyKey":"product-demo-001"}'
```

首次正常提交返回类似：

```json
{"id":"<任务 UUID>","imageUrl":"","duration":0,"pending":true}
```

轮询状态得到 `pending / running / completed / failed`。`pending: false` 本身不代表生成成功，幂等查询可能返回已失败的原任务，应读取状态。失败最终补偿额度；不要通过换幂等键无条件重复提交超时请求。

## 作图 Agent

以下接口均要求工作台权限，并校验会话归属。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/agent/models` | 语言模型及可选图片模型目录 |
| GET | `/api/agent/sessions` | 本人会话列表，可选 `limit` |
| POST | `/api/agent/sessions` | 创建会话，可传 `provider`、`model`、`title` |
| GET | `/api/agent/sessions/:id` | 会话详情、消息及批量图片快照 |
| PATCH | `/api/agent/sessions/:id` | 更新标题或语言模型 |
| DELETE | `/api/agent/sessions/:id` | 删除本人会话 |
| POST | `/api/agent/sessions/:id/messages` | 发送消息并接收 SSE |
| POST | `/api/agent/sessions/:id/messages/:messageId/cancel` | 持久化取消请求 |
| GET | `/api/agent/sessions/:id/events` | 会话级 SSE，跟踪图片与详情变化 |

消息正文示例：

```json
{
  "content": "请根据上传产品图制作一张白底主图",
  "requestId": "<本次提交的 UUID>",
  "attachmentIds": ["<本人上传附件的 UUID>"],
  "provider": "<语言供应商>",
  "model": "<语言模型>",
  "imageProvider": "<图片供应商>",
  "imageModel": "<图片模型>"
}
```

`content` 最多 8000 字符；附件可独立构成消息，具体校验由服务处理。`requestId` 可选，但推荐传入，并在请求结果不明时复用原值，避免重复调用。`imageProvider` / `imageModel` 用于显式选择绘图模型，需要配对提交；不传时按服务端可用配置选择。

消息 SSE 事件包括 `start`、`delta`、`image`、`image-update`、`done`、`error`。当前事件还附带 `eventId`、`sessionId`、`type`、`occurredAt`、`payload`；会话订阅使用 `ready`、`update`，其中更新快照位于 `payload.detail`。前端应能读取流式 POST，浏览器原生 `EventSource` 不适合直接发送带 Bearer 和 JSON 正文的该消息请求。

`done` 只结束文字与任务提交，不能把所有图片标为已完成。连接断开不会取消 Agent；显式取消也不会撤销已提交图片。事件 ID 供去重使用，不是全局顺序号，服务不承诺 `Last-Event-ID` 历史逐条重放；重连应重新读取详情。

## 私有附件与大肥鱼聊天

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| POST | `/api/chat-attachments` | 工作台 | 原始二进制上传，返回附件元数据与 ID |
| GET | `/api/chat-attachments/:id/content` | 工作台、本人附件 | 下载原文件 |
| GET | `/api/chat-attachments/:id/preview` | 工作台、本人图片附件 | 读取 JPEG 预览 |
| GET | `/api/companion/config` | 工作台 | 大肥鱼聊天配置 |
| POST | `/api/companion/chat` | 工作台 | 大肥鱼 SSE 聊天 |

附件上传不是 multipart：发送 `Content-Type: application/octet-stream`，将 URL 编码后的文件名放入 `X-File-Name`，请求体为文件原始字节。例如：

```sh
curl http://127.0.0.1:3001/api/chat-attachments \
  -H 'Authorization: Bearer <用户 token>' \
  -H 'Content-Type: application/octet-stream' \
  -H 'X-File-Name: product.jpg' \
  --data-binary @product.jpg
```

支持 JPG/JPEG、PNG、WebP、PDF、DOCX、TXT、MD、CSV、JSON。单文件最多 8 MiB，每条消息最多 4 个不重复附件 ID；PDF 最多 30 页，文档文字提取有 24000 字符预算，文本文件需 UTF-8。上传成功不保证语言模型具备看图能力，调用前需核对模型配置。附件必须通过鉴权接口访问，不使用 `/uploads` 公开路径。

大肥鱼 SSE 主要事件为 `mode`、`delta`、`done`、`error`。其断连行为与 Agent 不同：断开会中断本次上游回复。

## 画廊、提示词与视频

| 方法 | 路径 | 权限 | 用途 |
| --- | --- | --- | --- |
| GET | `/api/gallery/assets` | 工作台 | 本人已保留作品，支持游标分页与搜索 |
| GET | `/api/gallery`、`/api/gallery/folders` | 画廊 | 当前用户可见图片与所属用户目录 |
| GET / POST | `/api/gallery/groups` | 画廊 | 查询/创建分组 |
| PATCH / DELETE | `/api/gallery/groups/:groupId` | 画廊、归属校验 | 更新/删除分组 |
| GET | `/api/gallery/:id` | 画廊、可见性校验 | 图片详情 |
| PATCH | `/api/gallery/:id/favorite` | 画廊 | 收藏状态 |
| GET | `/api/prompt/options`、`/api/prompt/text-models`、`/api/prompt/language-models` | 工作台 | 提示词与语言模型选项 |
| GET | `/api/prompt/multimodal-models` | 用户及 `canUseProductTools` | 多模态模型选项 |
| POST | `/api/prompt/generate`、`/api/prompt/img2img` | 工作台 | 提示词生成/视觉辅助（`img2img` 请求体上限 16 MiB） |
| POST | `/api/prompt/product-understanding` | 工作台 | 商品图多模态需求识别（正文 `productImage`、`requirement`，请求体上限 16 MiB） |
| POST | `/api/prompt/product-suite` | 用户及 `canUseProductSuite` | 电商套图提示词规划（请求体上限 40 MiB） |
| GET | `/api/prompt/product-suite/presets`、`/api/prompt/product-suite/category-presets` | 用户及 `canUseProductSuite`、`canUseSharedPresets` | 管理员维护的套图/品类预设 |
| GET | `/api/prompt-library` | 工作台 | 提示词库 |
| POST | `/api/prompt-library/refresh` | 工作台 | 刷新提示词缓存，另有频率限制 |
| GET | `/api/suite-packs`、`/api/suite-packs/:id`、`/api/suite-packs/:id/v/:version` | 工作台 | 获取套图包及指定版本 |
| POST | `/api/suite-packs/expand` | 工作台 | 展开阶段提示词 |
| GET | `/api/skills` | 工作台 | 可用技能列表 |
| GET | `/api/platforms` | 用户 | 电商平台配置 |
| POST | `/api/feedback` | 用户 | 提交反馈 |
| GET | `/api/tasks`、`/api/tasks/:kind/:id` | 用户 | 个人任务中心列表（游标分页，支持 `kind` / `status`）与单任务详情 |
| POST | `/api/videos/images` | 工作台 | 经已配置 ImgBB 上传视频参考图片（请求体上限 8 MiB） |
| POST | `/api/videos` | 工作台 | 创建视频任务 |
| GET | `/api/videos`、`/api/videos/:id` | 工作台、本人记录 | 视频列表/状态与结果 |

视频提交主要字段包括 `prompt`、`provider`、`model`、`mode`、`width`、`height`、`numFrames`、`frameRate` 及可选幂等键 `requestKey`。`mode` 为 `text / image / keyframes`；图生视频需要公开可访问的 `sourceImageUrl`，关键帧模式需要 2–8 个 `keyframeUrls`。预设尺寸支持 **480p 档位**（`640x360`、`720x480`、`360x640`、`480x480`、`640x480`、`480x640`）与 **720p 档位**（`1152x648`、`1152x768`、`648x1152`、`768x768`、`1024x768`、`768x1024`）；本地图片转公网 URL 需要管理员配置 ImgBB。视频创建返回 202，并通过详情查询更新远端状态。

## 管理接口

以下接口要求管理员 token。表中采用路由组表达，具体请求字段请查看对应源文件。

| 路由组 | 主要能力 | 实现 |
| --- | --- | --- |
| `/api/admin/dashboard`、`/api/admin/usage/*`、`/api/admin/users/usage`、`/api/admin/generation-experience` | 仪表盘、模型/用户用量与体验统计 | `modules/admin/analytics.http.ts` |
| `/api/admin/monitor/realtime`、`/api/admin/monitor/realtime/:callId` | 进程内实时诊断快照、活跃请求与慢请求阶段耗时分析 | `modules/admin/monitoring.http.ts` |
| `/api/admin/users`、`/api/admin/users/:id/*`、`/api/admin/user-groups*` | 创建用户、分组、备注、权限、配额、停用与密码重置 | `modules/admin/accounts.http.ts` |
| `/api/admin/site-config`、`/api/admin/storage-info`、`/api/admin/logs` | 站点配置、存储信息与组合生成日志 | `modules/admin/siteConfig.http.ts`、`monitoring.http.ts` |
| `/api/admin/waste-images*`、`/api/admin/images/:id`、`/api/admin/videos/:id` | 清理预览、执行清理、删除媒体 | `modules/admin/media.http.ts` |
| `/api/admin/outbound-proxy*` | 全局出站代理设置、测试与清除 | `modules/admin/operations.http.ts` |
| `/api/admin/product-suite-presets*`、`/api/admin/product-suite-category-presets*` | 电商套图模板与品类预设 | `modules/admin/presets.http.ts` |
| `/api/config/admin/*` | 供应商设置、连通性测试、自定义协议、语言模型与 Sub2API 导入 | `modules/config/*.http.ts` |
| `/api/admin/skills*` | 技能编辑、排序、导入、重置与下载 | `routes/skills.ts` |
| `/api/platforms/admin*` | 电商平台配置 | `routes/commercePlatforms.ts` |
| `/api/prompt-library/admin/*` | 提示词源、抓取代理与刷新 | `routes/promptLibrary.ts` |
| `/api/admin/feedback*` | 查询/删除反馈 | `routes/admin.ts` |

配置接口对敏感值有专门的保留、更新和清除逻辑，不应把读取结果中的掩码再当作真实密钥回写。详细参数请按当前表单与服务端校验处理。

### 删除用户与移交关联资料

以下两个接口均需要管理员 token：

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/api/admin/users/:id/deletion-options?search=<用户名片段>` | 返回 `references: {projects, schemes}`、活跃接收账号 `candidates: [{id, username}]` 和 `hasMore`；不含待删用户或密码。最多返回 50 项，可用 `search` 缩小范围 |
| DELETE | `/api/admin/users/:id?transferToUserId=<接收用户UUID>` | 可选接收账号；有关联资料时必须明确指定其他活跃用户，服务端在同一事务中移交并删除 |

用户仍被项目或方案的 `ownerId` / `createdById` 引用且未指定接收账号时，返回 409：

```json
{"error":"该用户仍有关联项目或创作方案，请选择接收账号，移交资料后再删除","code":"ACCOUNT_TRANSFER_REQUIRED","references":{"projects":2,"schemes":3}}
```

数量包含归档资料；同一条记录同时引用两个字段时只计一次。显式移交保留项目和方案，更新它们的归属引用及版本。接收账号在删除事务中重新校验；不存在、停用或选择本人返回 400，不进行移交或删除。任一事务写入失败会回滚全部修改。

图片生成记录在删除账号后保留，视频记录与相关会话按原有级联规则处理。本地视频文件清理发生在数据库提交后；若返回 503 且 `userDeleted: true, cleanupPending: true, retryable: true`，账号已经删除，调用方应移除列表项并用原用户 ID 重试清理，不能当作账号仍存在。

## 错误与已退役入口

常见错误返回 `{"error":"描述"}`；参数校验可能附加 `details: [{"field":"字段","message":"原因"}]`。常见状态：400 参数/能力不支持，401 会话无效，403 权限不足，404 资源不可见或入口不存在，409 幂等/运行冲突，413 请求或附件过大，429 限流，503 队列、Worker 或上游暂不可用。SSE 建立后通过 `error` 事件传递错误，不能仅检查初始 HTTP 状态。

- `/api/image-chat/*`：入口已删除，不再挂载。
- `/api/prompt/multi-scene`：返回 404，多场景提示词入口已移除。
- `/api/config/admin/routing/*`：返回 404，模型路由管理已移除；新图片任务拒绝 `provider: logical`。
- `/api/projects`、`/api/schemes` 不再提供；历史项目和方案只保留删除账号时的数据移交。
- 浏览器直连图片执行不是新任务入口；新图片请求统一由服务端队列执行。

更多运行语义见 [系统架构](ARCHITECTURE.md) 和 [Agent 运行框架](AGENT_RUNTIME.md)。
