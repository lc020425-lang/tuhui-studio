# 项目逻辑检查记录 · 2026-10-26

本次以 main 提交 `ffe620ec96da695ea2059f700eef5f681db80a53` 的完整源码为基线，按业务链路分区阅读实现、调用方和既有测试，并为已确认的问题增加回归用例。此前完成的用户删除移交功能属于基线。本次同时增加管理员版本管理，具体运行方式见[版本更新与回退](VERSION_UPDATES.md)。

## 检查范围

| 范围 | 检查的主要关系 |
| --- | --- |
| 登录、权限与管理后台 | 引导管理员与统一登录、账号切换、过期凭据、后台接口和账户删除 |
| 图片生成与额度 | API 提交、Redis 队列、独立 Worker、失败退款、保留历史记录和已删除拥有者 |
| 视频生成 | 上游业务失败、查询并发、终态保护、额度回退和前端轮询 |
| Agent 与前端状态 | 会话缓存、异步请求、流回调、账号身份、深链接和权限失败 |
| 项目、方案与媒体 | 拥有者/创建者移交、图片保留、分组、清理竞态和私有附件生命周期 |
| 部署与版本交付 | Compose 服务边界、迁移门禁、镜像摘要、GitHub 发布、维护排空、失败恢复和回退 |

检查结果由下面的具体证据限定。静态阅读与回归测试无法覆盖所有外部模型行为、生产数据状态和真实服务器故障组合。

## 本次修复

| 问题 | 原触发与后果 | 处理及回归依据 |
| --- | --- | --- |
| Agent 状态跨账号残留 | A 退出后 B 在同一页面登录，旧会话仍可能展示；A 的迟到请求或流回调还能写入 B 的状态 | 身份变化时同步清空并递增身份代次，所有异步路径检查代次；403/404 清除无权读取的详情，服务暂不可用时保留本人缓存。[agentStore](../frontend/src/store/agentStore.ts)、[账号隔离测试](../frontend/tests/agentAccountIsolation.test.ts) |
| 请求使用了切换后的账号凭据 | A 操作已调用，异步拦截器稍后取到 B 的 Token，可能把旧操作按 B 的身份发出 | 请求创建时同步截取凭据；真实请求适配器测试覆盖用户和管理员凭据切换。[API 客户端](../frontend/src/api/index.ts)、[会话接口测试](../frontend/tests/sessionApi.test.ts) |
| Agent 深链接在重新登录后丢失 | `/agent?session=...` 被登录页的跳转白名单排除 | 将实际 Agent 路由纳入原有工作区权限检查，保留会话查询参数。[登录页](../frontend/src/pages/UserLoginPage.tsx)、[账号路由测试](../frontend/tests/accountRoutes.test.tsx) |
| 视频业务失败没有退还额度 | 上游 HTTP 200，但结果为 `failed`，直接写终态后跳过失败退款；再次处理又因已终态跳过 | 统一进入失败事务，将上游证据、失败终态与额度释放一起提交；重复失败只退款一次。[视频路由](../backend/src/routes/video.ts)、[路由生命周期测试](../backend/tests/videoRouteLifecycle.test.ts) |
| 视频终态被迟到查询覆盖 | 多个 API 进程可同时查询同一视频，进程内去重无法阻止旧 `in_progress` 或失败响应覆盖已完成结果 | 按数据库非终态条件更新，竞争失败后读取当前记录；不会下载或覆盖另一请求已保存的媒体。[视频生命周期](../backend/src/services/videoGenerationLifecycle.ts)、[路由生命周期测试](../backend/tests/videoRouteLifecycle.test.ts) |
| 前端视频状态倒退或新任务消失 | 定时器产生重叠请求，旧状态覆盖终态；刷新列表可能覆盖刚提交的任务 | 非重叠轮询、请求代次和终态/进度单向合并，隔离刷新与提交。[视频页](../frontend/src/pages/VideoPage.tsx)、[轮询测试](../frontend/tests/videoPolling.test.tsx) |
| 已删除拥有者的图片任务占用站点额度 | 保留的图片记录在删除拥有者后 `userId=null`，随后失败时整段额度释放被跳过 | 站点槽始终释放，仅在拥有者仍存在时返还个人槽。[额度服务](../backend/src/services/generationQuota.ts)、[失败测试](../backend/tests/generationFailure.test.ts)、[额度测试](../backend/tests/generationQuota.test.ts) |
| 图片清理先删文件，再发现图片已被保留 | 管理员清理与用户保留/分组并发，数据库条件更新跳过，但文件已经删除 | 先以条件更新取得删除权，标记为 `discarded` 后再删文件；保留原 URL 作为失败重试依据，成功后才清空。保留操作使用事务和条件更新，防止复活已领取的删除记录。[生命周期服务](../backend/src/services/imageLifecycle.ts)、[交错与重试测试](../backend/tests/imageLifecycleConcurrency.test.ts) |
| 引导管理员名称与统一登录规则不一致 | `ADMIN_USERNAME` 可接受中文或较短名称，但统一登录按普通新用户的 ASCII 长度规则拒绝该账号 | 兼容既有引导管理员名称，保持普通账号创建策略；修改与测试见[认证路由](../backend/src/routes/userAuth.ts)和[账户回归测试](../backend/tests/accountRegression.test.ts) |
| 反馈接口失败被显示为空列表 | 后台吞掉反馈读取错误，管理员无法区分请求失败、仍在加载和“暂无反馈” | 使用独立请求状态，显示错误及局部重试；仅在成功读取空列表后显示暂无反馈，重试保留其他未保存设置。[站点设置](../frontend/src/components/admin/SettingsTab.tsx)、[设置测试](../frontend/tests/adminSettings.test.tsx) |

这些修复不增加数据库迁移。图片清理的删除权使用现有 `discarded` 生命周期；未完成的物理删除会保留重试依据。

## 已确认但尚未处理

| 优先级 | 问题与适用条件 | 建议后续工作 |
| --- | --- | --- |
| P2 | 删除用户时 `ChatAttachment` 数据库行级联删除，但账户清理清单只覆盖视频，私有附件的 `.bin` 和预览 `.jpg` 可能成为孤儿文件；附件还没有单独删除入口 | 将附件加入持久化清理清单，先记录待清理路径再删除账号，提供权限校验、失败重试及配额重算。参见[账户清理](../backend/src/services/accountDeletion.ts)、[附件服务](../backend/src/services/chatAttachments.ts) |
| P2，手动启用时生效 | 历史 `maintenance/image-retention.cjs` 按时间选候选，未遵守当前图片保留/分组语义；默认 Compose 没有运行它 | 迁移到当前生命周期服务，或补齐保留/分组条件和并发领取协议后再启用。参见[历史脚本](../maintenance/image-retention.cjs) |
| P3，历史模块 | 旧画布的版本检查指向 `basketikun/infinite-canvas`，不代表图绘版本；当前主路径已停用该旧画布 | 后续删除旧模块或在重新启用前接入图绘版本接口。参见[旧版本检查](../frontend/src/infinite-canvas/hooks/use-version-check.ts) |

P2 表示应安排处理的功能或数据生命周期问题，P3 表示当前主流程之外的维护事项。新管理员版本面板使用本项目仓库和带校验信息的正式发布，不使用旧画布检查结果。

## 版本管理检查结论

应用运行在容器内，直接让 Web 进程替换自身或操作宿主 Docker 会使执行控制随容器重启而丢失。本次将执行控制放在独立宿主服务，使用持久状态和 Unix socket；Web 容器只持有机器令牌与受限接口。

自动更新和回退要求数据代次与迁移清单完全一致，镜像必须固定到发布清单内的 SHA-256 摘要。回退切换应用镜像并保留当前数据。数据库结构变化、缺少发布清单、旧 SQLite 镜像、未知基线或无法确认排空时，界面给出阻止原因，由运维执行单独的迁移与恢复流程。

宿主登记基线时核对实际运行的存储、环境、网络和服务身份，并保存 root 私有的封存 Compose 配置；自动切换使用封存配置与镜像覆盖，避免原 YAML 或环境文件后续变化影响数据库卷。活动目录和历史媒体目录都必须解析到 `/data` 内；无法满足这些约束的实例保留手动运维方式。

## 验证与限制

回归覆盖账号切换后的迟到响应、视频重复失败/终态竞争、拥有者删除后的全局额度、图片保留/清理交错及文件删除失败重试。版本链路另有发布元数据、GitHub 返回校验、管理接口、界面和宿主更新器状态机测试。完整执行结果以本提交对应的 CI 和最终交付说明为准。

本地工作环境没有 Docker Engine，也没有生产服务器连接。GitHub Actions 新增隔离的 `updater-smoke`：构建真实 API/Worker 镜像，通过应用挂载的 Unix socket 执行同结构回退，验证数据库、媒体和加密配置保留，并将 pg_dump 恢复到独立临时数据库。该任务的实际通过情况以本提交的 Actions 为准；它不等同于生产环境升级或备份恢复验收。真实模型调用和浏览器端人工验收尚未完成。更新器的模拟故障测试应与部署目标上的首次更新/回退演练配套使用；本报告不构成生产环境验收记录。
