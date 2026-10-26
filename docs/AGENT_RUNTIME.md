# 图绘 Agent 运行框架（2026-10-25）

当前实现入口为 /agent，沿用现有 UI、主题、账号权限、供应商配置和生图任务链路。本文件更新 WorkBuddy 首版 Agent 的框架，旧电商 AgentRun / AgentShot 不是本模块的运行记录。

## 模块

| 职责 | 代码 |
|---|---|
| 路由、鉴权、校验、限流 | backend/src/routes/agent.ts |
| 类型和上下文预算 | services/agent/contracts.ts、context-builder.ts |
| 会话和详情 | session-service.ts |
| 轮次编排与提交事务 | turn-service.ts、turn-repository.ts |
| 持久化取消、租约和中断恢复 | runtime.ts |
| 协议适配与统一流传输/降级 | provider-adapters.ts、provider-stream.ts |
| 工具解析和生图执行 | tool-parser.ts、image-tool.ts |
| 通知、会话事件和 SSE 写入 | events.ts、session-events.ts、sse.ts |
| 日志 | observability.ts |

agentChat.ts / agentStream.ts / agentTools.ts 保留为原导入路径的兼容导出，本身不再承载实现。图片 Worker 仅调用 queue/generationEvents.ts 的最小通知接口，不依赖路由或 SSE。

## 运行流程

1. 服务端从登录会话校验 userId 与会话归属。纯文字只解析语言模型；检测到实际工具调用后才选择绘图模型。
2. PostgreSQL 会话级事务锁串行分配消息位置。可选 requestId（UUID）在会话内唯一，用户/助手消息对在同一事务创建。重复 requestId 只返回既有状态，不重新调用模型或生成图片；同一键携带不同正文返回 409。旧客户端不传键仍可使用，但无法从两个相同正文判断是否属于同一请求。
3. 模型优先流式；OpenAI、Gemini、Anthropic 的原始帧只在 adapter 里解析。统一处理非 SSE、无首 token、非 2xx 和降级。显式取消也贯穿一次性降级请求。
4. 标记过滤器跨任意拆包工作；有效 IMAGE_GEN 块转成 AgentToolCall，坏块按既有容错规则保留。count 归一化为 1–4，一轮最多 4 张，prompt 最长 1000 字。
5. 生图只调用 generateImage()；幂等键继续是 messageId:position。图片占位按 messageId / position upsert；额度与队列仍由主站处理。只有文本和任务提交结束才发送 done；它不代表图片已经完成。
6. Worker 落库后发布 running / completed / failed 通知。API 收到通知后批量读取已鉴权会话快照，经会话级 SSE 更新。图像 URL 仍由 imageUrlForAccess() / thumbnailUrlForAccess() 构造。
7. GeneratedImage 是图片状态真相。详情会修复“任务已入队但占位关联未写回”的窗口，通过既有幂等键找回 generationId，不重新提交。chatTurnId || agentTurnId 的 kept 保活规则保留。

## API

前缀 /api/agent，所有端点使用用户会话和 canUseWorkspace 权限：

| 方法 | 路径 | 行为 |
|---|---|---|
| GET | /models | 语言模型目录 |
| GET | /sessions | 会话列表 |
| POST | /sessions | 新建会话 |
| GET | /sessions/:id | 详情与批量图片快照 |
| PATCH | /sessions/:id | 标题/模型 |
| DELETE | /sessions/:id | 删除本人会话 |
| POST | /sessions/:id/messages | 原文本 SSE，新增可选 requestId |
| POST | /sessions/:id/messages/:messageId/cancel | 先持久化取消，再广播 |
| GET | /sessions/:id/events | 新增会话级 SSE，负责详情/图片后续更新 |

原事件 start / delta / image / image-update / done / error 的已有字段继续在顶层提供，同时附加 eventId、sessionId、type、occurredAt、payload。新连接发送 ready 与 update；update.payload.detail 是服务端批量会话快照。

eventId 是不透明的唯一去重标识，不是全局排序号。没有持久化事件日志，不承诺 Last-Event-ID 逐事件重放；重连后以详情补偿，数据库终态优先。会话连接只提供快照，不自动重发上一次用户消息。

## 取消与终态

数据库新增 requestKey、cancelRequestedAt、leaseExpiresAt 三个可空字段，迁移为 20261025150000_agent_runtime_reliability。

取消先通过归属与非终态条件写入 cancelRequestedAt / cancelled，再发布 Redis 通知。执行端同时有本地 AbortController、跨进程通知和每秒数据库检查。重复取消幂等；完成状态不会被迟到取消覆盖。Redis 失败返回 503 并明确“请求已保存，通知不可用”，执行端仍按数据库标记停止，不伪造即时成功。

文本状态：pending / streaming → completed | failed | cancelled。终态不能重新变成 streaming。取消停止后续文本与未提交工具；已提交图片继续走原任务生命周期，不额外扣费或在恢复时重放。

轮次租约为 30 秒，每秒检查并续约/保存可见正文；服务端每 10 秒检查过期租约，详情读取也会检查。无租约的旧数据按原 10 分钟边界修复。服务退出/数据库检查异常造成的中断标记 failed，显式取消才标记 cancelled。无法安全续传模型文本时不自动重放，由用户明确重试。

## 前端恢复

agentEventReducer.ts 是消息与图片的唯一归并入口。重复增量以 offset 去重，图片按稳定 ID 合并，迟到 streaming 和 pending 不覆盖终态。done 只结束文本，仍在生成的图片继续显示。

agentTurnController.ts 管理会话订阅、3 秒重连、10 秒批量详情补偿和重新可见时刷新。每会话至多一条当前页面订阅，不为每张图建轮询。组件卸载停止定时器和本地传输，断连不调用服务端取消。首次会话在发送前更新 URL，文本期间刷新仍可进入同一会话。

## 多实例和部署

API 实例必须共享 PostgreSQL 和同一 Redis；Redis 数据库索引不隔离 Pub/Sub，因此 Agent 频道包含数据库名称。独立实例应使用独立 Redis 或数据库/命名空间，不能仅换 Redis DB index 就假定通知隔离。

数据库存最终状态，Redis 只发提示；通知丢失由详情读取和周期补偿修复。现阶段快照事件会读取整会话，超长会话需要后续分页/增量优化，不能宣称已支持无限历史。

维护时先排空任务、保存镜像和数据库/媒体/Redis/环境配置，再构建更新。migrate 成功后 API/Worker 才能启动，两者必须同镜像。应用退出会关闭 SSE 并中断正在执行的文字轮次；图片由主站队列继续执行。维护后台仍跟踪断连后的轮次，不能把关闭 SSE 当作后台工作完成。

本次迁移仅加可空列和索引；可回退到“优化前、已含 WorkBuddy Agent”的镜像并保留新增列。不要回退到更早完全移除 Agent 的镜像，也不要删除字段或清空卷。源代码和升级前备份位于 E:/tuhui-draw/.aiproject/agent-framework-20261025/。

## 验证范围

单元测试覆盖协议、坏工具块、任意字符拆包、状态归并、订阅清理。隔离 PostgreSQL / Redis / BullMQ Worker 验证幂等、取消、Redis 故障、租约恢复、图片事件、保活、关联恢复与额度回退；测试上游是本机 HTTP fixture。

真实付费供应商的出图、取消、断连、额度耗尽和延迟媒体访问需要有效配置后单独验收；本轮不把 fixture、类型检查或源码阅读记为真实供应商通过。实际结果见 verification/agent-framework-20261025/。
