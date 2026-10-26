> 2026-10-25：连续改图模块已按最新要求移除。本文仅为历史设计与存量任务兼容记录，不能作为恢复入口或接口的指令。

# 连续改图（Gemini 原生多轮改图）

用户在「连续改图」页面（`/image-chat`）和 Gemini 图片模型多轮对话：每轮说一句要求，基于上一张图接着生成；模型带着这条分支之前的全部要求和图片（原生多轮记忆）。也可以从任意一轮「从这张继续」分叉，所以一个会话是一棵轮次树。

和画布双向关联：
- 单张图或整条改图过程可以「送到画布」，按顺序生成连线的图片节点，节点带当轮要求（前端已完成）。
- 画布图片节点右键「用连续改图继续」，带着这张图开一个新对话（前端已完成）。

始终在服务器上生成（不走浏览器直连），Key 不下发到浏览器。

## 当前状态

| 部分 | 状态 |
| --- | --- |
| 前端页面、组件、接口封装、画布联动 | 已完成，有测试 |
| 数据表与迁移 `20261015120000_add_image_chat` | 已完成 |
| 路由与参数校验 `routes/imageChat.ts` | 已完成 |
| 会话增删改查、模型列表、提交前校验 `services/imageChat.ts` | 已完成，有测试 |
| 多轮历史纯函数 `services/imageChatHistory.ts` | 已完成，有测试 |
| 提交一轮（存参考图、建轮次、入队） | 已完成，复用现有队列、额度与幂等机制 |
| worker 组装多轮历史、provider 多轮请求、结果回写 | 已完成，包含失败补偿与原始图片字节保存 |

2026-10-15 已完成后端接入；构建、单元测试、部署与真实生成验证记录见服务器 `changes/20261015-image-chat/`。

## 接口约定

前缀 `/api/image-chat`，需要登录且有 `canUseWorkspace` 权限。JSON 上限 24MB（`app.ts`）。

| 方法与路径 | 请求 | 响应 |
| --- | --- | --- |
| `GET /models` | – | `{ models: [{ provider, label, model }] }`：只列 Gemini 原生协议的图片模型 |
| `GET /sessions` | – | `{ sessions: ImageChatSessionView[] }`，按更新时间倒序 |
| `POST /sessions` | `{ provider, model, title?, aspectRatio?, imageSize? }` | 201 `ImageChatSessionView` |
| `GET /sessions/:id` | – | `{ session, turns: ImageChatTurnView[] }`，turns 按 position 升序 |
| `PATCH /sessions/:id` | `{ title?, provider?, model?, aspectRatio?, imageSize? }` | `ImageChatSessionView` |
| `DELETE /sessions/:id` | – | `{ success: true }` |
| `POST /sessions/:id/turns` | `{ text, parentTurnId?, referenceImages?, aspectRatio?, imageSize?, idempotencyKey? }` | 202 `ImageChatTurnView`（status pending） |

- `parentTurnId`：`null` 表示从头开始（新的根）；不传表示接着最新一个已完成的轮次；传 id 必须是本会话里已完成的轮次。
- `referenceImages`：最多 6 张 PNG/JPEG/WebP data URI，每张解码后小于 10MB（前端已把长边压到 2048）。
- `aspectRatio`：`1:1 4:5 5:4 3:4 4:3 2:3 3:2 9:16 16:9 21:9`；`imageSize`：`1K 2K 4K`。
- 前端用现有的 `GET /api/generate/status/:generationId` 轮询进度，完成或失败后重新拉 `GET /sessions/:id`。所以生成任务必须是一条普通的 `GeneratedImage` 任务。
- 字段定义见 `backend/src/services/imageChat.ts`（`ImageChatSessionView`、`ImageChatTurnView`）和前端 `frontend/src/api/index.ts` 末尾，两边一致。

## 数据表

- `ImageChatSession`：会话，记录绑定的 provider/model 和新轮次的默认比例、分辨率。
- `ImageChatTurn`：一轮。`parentTurnId` 组成树；`generationId` 指向生成任务（唯一）；`status` 与任务同步。
  - `referenceImages`：JSON `[{ url, mimeType, accessToken }]`，参考图存成私有文件，`url` 加 `access_token` 才能访问。
  - `modelParts`：JSON，模型这一轮返回的 parts **原样保存**（`text`、`thought`、`thoughtSignature` 和不认识的字段都保留），只有图片字节移到存储：`inlineData` 换成 `storedImage: { url, mimeType }`。
  - `modelText`：模型返回的可见文字（不含 thought），用于展示。

## Gemini 多轮规则（必须遵守）

依据 Google 官方文档（Image generation、Thinking、Thought signatures，2026-10）：

1. 用 `generateContent`，自己管理历史（stateless）。Sub2API 的 Gemini 原生路由 `/v1beta/models/{model}:generateContent` 支持；新的 Interactions API（`/v1beta/interactions` + `previous_interaction_id`）Sub2API 没有路由，不要用。
2. `contents` = 历史（user / model 交替）+ 当前 user 轮。user 轮：`[{ text }, ...参考图 inlineData]`。
3. **模型轮必须把收到的 parts 原样回传**，包括挂在 part 上的 `thoughtSignature` 和 `thought` 块，不能删改；回放时只把 `storedImage` 还原成 `inlineData`，且必须是原始字节，不能是重新编码后的图。
4. 不请求 `includeThoughts`。如果响应里仍有 `thought: true` 的部分（包括草稿图），照样存、照样回放；给用户看的图取**最后一个非 thought 的内联图片**（`finalImagePartIndex`）。
5. `generationConfig`：`responseModalities: ['TEXT', 'IMAGE']`，`imageConfig: { aspectRatio, imageSize }`。`imageSize` 只发给 Gemini 3 系列图片模型，`gemini-2.5-flash-image` 和 Lite 只支持 1K，不要发。
6. 历史窗口：最多 6 个已完成轮次、内联图片合计 14MB（`IMAGE_CHAT_HISTORY_*` 常量），超出从最老的轮次整轮丢弃，父轮始终保留（`selectHistoryWindow`）。Google 内联请求上限约 20MB。
7. 会话中途换模型是允许的（文档：换模型时也要回传之前的 thought 块）。

## 服务端实现

- 提交前校验会话归属、模型、父轮次及参考图实际格式；参考图保存在私有目录，仅持有对应访问令牌的 URL 可读取。模型额外返回的内部图片不会通过静态接口公开。
- 以会话行锁分配轮次顺序。生成记录、额度预占和 `generationId` 关联在同一事务提交，再进入现有 BullMQ 队列；并发重复提交只保留获胜轮次，生成额度只扣一次。
- worker 只回放选中分支，最多保留 6 个完整历史轮次；先统计图片大小，再读取选中窗口。实际请求超过 20MB 时在调用上游之前报错。
- 内置 Gemini 与自定义 Gemini 协议都直接发送多轮 contents，支持 JSON 和 SSE 返回；保存全部模型 parts，包括 thought 和 thoughtSignature，最终展示最后一张非 thought 图片。
- 连续改图的主图强制保留上游原始字节，包括长边超过 4096px 的图片；缩略图独立生成。模型额外图片保存在会话目录中，下一轮按原始字节恢复。
- 完成时在同一事务保存生成结果和轮次历史，并将生成图保留到资产库。失败时通过现有 `failGeneration` 同步轮次状态并退还额度。
- 进程在建轮次后、入队前退出形成的孤立 pending 轮次，在两分钟后读取会话时转为失败。生成进行中的会话不能删除；结束后删除会话会清理参考图和额外模型图，资产库主图保留。

## 本机部署

部署目录 `/root/draw-local-new-20261013`，Compose 项目名 `draw-local-new`，域名 `https://draw.cqyxcy.cn`。
构建新镜像后执行 `docker compose run --rm migrate`，再更新 app 和 worker。更新 worker 前暂停队列领取并等待当前任务结束，更新完成后恢复队列。
迁移仅新增 `ImageChatSession` 和 `ImageChatTurn` 两张表及关联索引，旧版程序可以继续使用原有表。
配置密钥保持原值，不重新运行首次安装或切站脚本。源码和数据库备份、构建日志、验证脚本及发布记录在 `changes/20261015-image-chat/`。

## 管理员配置

- 「API 配置 → 绘图模型」添加或使用已有供应商：协议选「Gemini generateContent（原生接口）」，Base URL 填 Sub2API 地址（或官方 `https://generativelanguage.googleapis.com`），Key 填 Sub2API 里 Gemini 分组的 Key（或官方 Key），勾选 Gemini 图片模型（如 `gemini-3-pro-image`、`gemini-3.1-flash-image`、`gemini-nano-banana-2.1`），模型能力勾选文生图和图生图。
- 内置的 Gemini 供应商必须配好 HTTP 代理，否则不会出现在连续改图的模型列表里。
- 平台的「Sub2API 同步导入」只能建 OpenAI 协议的绘图分组，Gemini 原生供应商要手动添加。

## 已知限制

- 4K 多轮时历史图片很大，窗口会自动缩到只带父轮；单轮仍超过 Google 内联上限时会失败，日常建议 1K/2K。
- 手机底部导航只显示前 6 个入口，加入「连续改图」后「AI 视频」需要从左上角菜单进入。
