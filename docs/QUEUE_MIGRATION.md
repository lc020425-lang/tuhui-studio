# P0 执行层迁移：PostgreSQL + BullMQ worker

本文档记录 P0 重构后的执行层结构、验收方式和后续扩展点。

## 1. 结构变化

| 关注点 | 迁移前 | 迁移后 |
| --- | --- | --- |
| 数据库 | PostgreSQL（`DATABASE_URL`） | PostgreSQL（`DATABASE_URL`） |
| 任务执行 | API 进程内 `runGeneration` + `activeGenerations` Map | 独立 worker 进程消费 BullMQ 队列 |
| 并发限制 | 进程内内存信号量（`aiConcurrency.ts`） | `worker.concurrency`，仍由 `max_ai_concurrency` 配置 |
| 重试 | 无（失败即终态） | 队列承担：3 次尝试，5s 指数退避 |
| 重启恢复 | 启动时把 pending/running 全部标为失败 | 启动时对账：缺失的队列任务重新入队 |
| 陈旧清理 | 每 15 分钟清理 2 小时以上的 pending/running | 由队列重试与对账接管，24 小时以上标记放弃 |
| 幂等 | 无 | `idempotencyKey`（按用户唯一） |

内存信号量（`withAiConcurrencyLimit`）保留给进程内的语言模型调用（prompt/vision 辅助），
图片生成不再使用它。

## 2. 任务模型

任务记录仍是 `GeneratedImage`，新增四个字段（迁移 `20260918120000_add_generation_task_fields`，纯 expand 操作）：

- `attempts`：已完成的 worker 尝试次数（含当前一次）。
- `schemaVersion`：提交时的任务协议版本；worker 拒绝高于自身支持版本的任务。
- `idempotencyKey`：可选客户端幂等键，`@@unique([userId, idempotencyKey])`。
- `jobPayload`：完整请求载荷（prompt、provider、model、尺寸、img2img 的 sourceImage/mask/strength、seed 等）。

队列载荷只包含 `{ generationId, schemaVersion }`（`src/queue/generationQueue.ts`）。
密钥、prompt 与图片数据都不进 Redis；worker 执行时从 PostgreSQL 重新解析 provider 配置并解密密钥，
因此轮换密钥、修改渠道配置会在下一次尝试时生效。

## 3. API 契约（未变）

- `POST /api/generate` → `{ id, imageUrl: "", duration: 0, pending: true }`，立即返回。
  可选 body 字段 `idempotencyKey`（或 `Idempotency-Key` 请求头）：重复提交返回原任务。
  队列不可用时返回 503，并已回退配额预占。
- `GET /api/generate/status/:id` → 原有字段不变。
- 配额：提交时在事务内预占，终态失败时按任务创建日期回退（`failGeneration` 幂等）。
- `GET /api/runtime-status` → 仍是 `{ active, limit, queued }`，现在合并队列与进程内统计。

## 4. Worker 行为

- 入口：`src/worker.ts`（`npm run worker` / `npm run worker:dev`）。
- 队列：`generation`，job 名 `generate`，`jobId = 任务 id`（重复入队自动去重）。
- 并发：启动时读取 `max_ai_concurrency`；管理员修改配置后通过 Redis 频道 `generation:concurrency` 即时生效。
- 失败分类：`HttpError`（配置缺失/模型停用）与 `diagnostics.retryable === false` 直接终态。
  上游请求一旦发出，超时、网关错误、保存失败等都按终态处理，避免中转重复计费；只有供应商明确标记
  `retryable: true` 的情况（429、503、账号池繁忙、连接超时）才按队列退避重试。最终失败由
  `persistFinalFailure` 调用 `failGeneration`。
- 执行方式：worker 用任务所有者的个人生图 Key（如有）在服务器端调用上游，否则用分组共享 Key；
  单次请求超时由 `IMAGE_REQUEST_TIMEOUT_SECONDS` 控制（默认 600 秒）。
- 停顿恢复：BullMQ `maxStalledCount: 2`；worker 崩溃后任务会被重新领取。
- 启动对账：`reconcilePendingGenerations`（`src/queue/generationReconciler.ts`）。

## 5. 环境变量与本地开发

```bash
# backend/.env
DATABASE_URL=postgresql://ai_drawing:ai_drawing@127.0.0.1:5432/ai_drawing?schema=public
REDIS_URL=redis://127.0.0.1:6379
```

```bash
docker compose up -d postgres redis   # 只起基础设施
npm run db:migrate:deploy             # 应用 Postgres 迁移
npm run dev                           # API
npm run worker:dev                    # worker（另一个终端）
```

## 6. 测试

- `npm test`：单元/集成测试（不依赖真实基础设施）。
- `npm test`：单元/集成测试（不依赖真实基础设施）。
- 队列行为测试：`tests/generationQueue.test.ts`（入队参数、对账、最终失败、schemaVersion 守卫）。
- 提交行为测试：`tests/generationSubmission.test.ts`（幂等键、入队失败补偿、配额拒绝）。

## 7. 扩展点

- 新模型/新渠道：实现 `AIProvider` 并注册（`src/services/aiProviders`）。
- 新任务类型：新增队列或复用 `schemaVersion` 提升协议版本。
- 部门公平、成本审计：在队列侧按部门分队列或加权重，在任务表记录成本字段。
- 存储平台化：`imageStorage` 已集中，替换为 S3/MinIO 实现即可；届时可把 `jobPayload` 中的 base64 图片迁移到对象存储。
