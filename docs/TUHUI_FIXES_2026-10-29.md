# TUHUI 修复与全量实施记录（2026-10-29）

> 依据 `docs/TUHUI_整体架构与功能优化方案_2026-10-29.md` 实施。
> **第 1—5 节为前两批历史记录，不代表当前源码的全部行为；例如模型名正则、updatedAt 水位、计数失败降级为 0 均已被第三批重新设计，不能作为全量验收结论。**
> 第 6 节记录 F01—F17 全量实施的当前证据及未通过项。隔离测试数据库的迁移不等于业务数据库已迁移；类型与专项测试通过不等于可发布。

## 1. 已修复

| 编号 | 原问题 | 修复方式 | 证据 |
|---|---|---|---|
| F01 | 搜索/阅读活动不解首字计时，3 秒无正文即中断并重发，可能重复调用付费接口 | 新增 `firstActivity` 状态；任何搜索、阅读、来源、思考摘要事件都视为上游已工作，清除首字计时。已产生活动但无正文时不再降级重发，改为明确报错 | `provider-stream.ts`；`agentSearchSafety.test.ts` 中“搜索 90ms 后出正文、首字阈值 30ms”用例断言未触发 fallback |
| F02 | `response.failed` / `response.incomplete` 未识别；流未收到完成事件就 EOF 仍返回成功 | 适配器新增 `failed` 帧；`readStream` 优先返回上游失败原因；Responses 路径必须显式收到 `response.completed` 才算成功 | `provider-adapters.ts`、`provider-stream.ts`；两条失败/半截流用例均断言抛出 502 |
| F03 | 所有无图片轮次一律开启搜索，Gemini/Anthropic 降级会 400 | 新增 `supportsNativeWebSearch(protocol, model)` 能力门控，仅 OpenAI 兼容协议且模型为 GPT/Grok/o 系列时启用；降级请求同样过滤 | `languageClient.ts`、`provider-adapters.ts`、`turn-service.ts`；门控单测覆盖 5 种组合 |
| F04 | 一次搜索返回多条来源时只取第一条 | 改为收集全部来源并逐个下发，上层按 URL 去重 | `provider-adapters.ts`；三来源用例断言顺序与数量 |
| F05 | 正文裸链接和 Markdown 链接直接留在回答里 | 新增 `reply-sources.ts`：链接移出正文，正文只留标题，来源统一放尾部标签；代码块内 URL 不处理；拒绝带凭据和非 HTTP(S) 地址 | `reply-sources.ts`；4 条用例覆盖顺序、代码块、去重与不安全 URL |
| F09 | 模型配置列表把解密后的 API Key 返回浏览器 | `serialiseProvider` 不再返回明文，只保留 `apiKeyConfigured` 与 `apiKeyHint`；编辑页留空即沿用原密钥（复用既有 `storedOrSubmittedApiKey`） | `config.ts`；前端原本已按 `apiKeyConfigured` 判断，无需改表单 |
| F06 | 取消只显示“已取消”，用户不知道已提交的图片仍在跑 | 新增 `cancelNotice(n)`；取消接口、图片提交后取消、流中断收尾三条路径统一现查数据库未终态图片数，文案为“已停止文本生成；已提交的 N 张图片会继续完成”；响应附可选 `cancel` 摘要；计数失败降级为“已停止生成”，不让收尾本身报错 | `turn-service.ts`、`contracts.ts`、`runtime.ts`；`agentCancelSemantics.test.ts` 覆盖“先取消再收尾”的覆盖顺序 |
| F07 | 断线重连时旧快照可能把已完成消息改回生成中，或把完成改成取消 | 用消息已有 `updatedAt` 做版本水位（不新增字段）：旧快照不能回退正文与终态；同版本终态冲突保留旧状态但接收新错误与完成时间；图片仍走 rank 保护 | `agentEventReducer.ts`；`agentSnapshotVersion.test.ts` 11 例，含跨时区时间戳与同毫秒冲突 |

## 2. 结构调整

- 新增 `backend/src/services/agent/reply-sources.ts`，把正文与来源的归一逻辑从 `turn-service.ts` 抽出，便于单测与后续复用。
- `turn-service.ts` 移除内联实现，改为引用该模块。

## 3. 验证结果

| 检查 | 结果 |
|---|---|
| 后端定向测试（5 文件） | 58 通过 / 0 失败 / 0 跳过 |
| 新增 `agentSearchSafety.test.ts` | 11 通过 |
| 新增 `agentCancelSemantics.test.ts` | 5 通过 |
| 前端定向测试（7 文件） | 43 通过 / 0 失败 / 0 跳过 |
| 新增 `agentSnapshotVersion.test.ts` | 11 通过 |
| 后端 `tsc` / 前端 `tsc` | 均退出码 0 |
| Docker app / worker | healthy，健康接口 `status: ok` |

测试使用现有 mock/fixture，不访问真实供应商、数据库或 Redis。

独立验证（QA，不复用实现者测试）用 esbuild 直接加载 `agentEventReducer` 真实代码，跑了 21 个自造场景加 144 组与改动前实现的等价性对照，确认：旧快照不回退终态、跨时区时间戳判为同版本、正常前进不被误挡、图片不降级。该轮验证发现“取消文案会被收尾覆盖”，已在本批修正并补测试。

## 4. 本轮未做

- **F08**：视频提交幂等与未知受理对账，需要新增数据库字段和迁移，应单独评审。
- **F10**：动作级权限与配额事务统一，涉及配额写入路径。
- **F11 / F12**：大模块拆分与任务中心。
- **F14 / F15**：附件清理与媒体治理。

以上仍按方案中的 T03—T05 分批实施。

## 4.1 已知残留

- `finalizeMessage` 对 cancelled 仍允许覆盖 error，本批靠“三处路径都查库、口径一致”保证一致。将来若新增第四条取消写路径，需同样使用 `cancelNotice(await countPendingImages(id))`；若要根治，可改为“库中已有非空 error 则不覆盖”。
- `AgentCancelSummary` 目前只有契约，前端 UI 仍渲染 `message.error` 的文案，接入新 UI 时需读取 `message.cancel`。
- 取消路径比原先多一次图片计数查询（数据库故障时降级，不影响取消成功）。

## 5. 回退方式

本轮无数据库变更。回退只需恢复以下文件到改动前版本：

```text
backend/src/services/agent/provider-stream.ts
backend/src/services/agent/provider-adapters.ts
backend/src/services/agent/turn-service.ts
backend/src/services/agent/contracts.ts
backend/src/services/agent/runtime.ts
backend/src/services/agent/reply-sources.ts   （新增，可直接删除）
backend/src/services/languageClient.ts
backend/src/routes/config.ts
backend/tests/agentSearchSafety.test.ts        （新增）
backend/tests/agentCancelSemantics.test.ts     （新增）
frontend/src/store/agentEventReducer.ts
frontend/src/api/agent.ts
frontend/tests/agentSnapshotVersion.test.ts    （新增）
```

## 6.0 按实测参数说明修正 OpenAI Images 生图/改图接口

依据外部实测文档（sub2api，`gpt-image-2` / `gpt-image-2.5`）修正接口层，不动前端与数据库：

- `types.ts`：`GenerateOptions` 增加可选 `background`、`outputFormat`、`outputCompression`、`responseFormat`。
- `customOpenAICompatible.ts`：`isGptImageModel` 家族判定；`validateGptImageOptions` 在发请求前拦截 prompt 空/超 32000、size 非 `auto` 或 `宽x高`、quality 越档、format/background 枚举非法、透明配 JPEG、压缩越界、蒙版与参考图尺寸不一致；`imageQuality` 对 gpt-image 透传 `auto/low/medium/high`（2.5 另加 `xhigh/max`），`hd→high`、`standard→medium` 仅作本地别名；请求体追加 `background/output_format/output_compression/response_format`，且不再向 gpt-image 发送实测无效的 `seed`/`strength`；响应解析支持 `image_generation.completed` / `image_edit.completed` 顶层事件与单对象 `data`，跳过 `partial_image` 预览，缺 mime 时按请求格式回填。
- `routes/generate.ts`：quality 白名单补 `auto/xhigh/max`，新增四字段校验与透传。
- `generationRunner.ts`：任务载荷与 worker 重放保留这四个字段，避免入队即丢参。
- `imageModelPresets.ts`：质量枚举补 `auto/xhigh/max`，模型级支持性校验仍按模型生效。

验证：新增 `gptImageParameters.test.ts` 18 例；独立复跑 5 个相关文件 **238 条全部通过**（`gptImageParameters` 18、`customOpenAICompatible` 41、`serverImageExecution` 21、`imageModelPresets`、`generationSubmission`），`failedModules/pending/unhandled/skipped` 均为 0，后端 `tsc --noEmit` 退出码 0。

未做：前端未暴露 `xhigh/max/transparent/outputFormat/outputCompression` 开关（后端已就绪）；`partial_images` 未开放（实测无中间预览）；内置 `openai.ts` 渠道仍为三档 quality；未调用真实上游验证出图效果。

## 6. 第三批：F01—F17 全量实施与验收进度

本节替代前文历史阶段的“未实施”判断，但不将代码落盘等同发布通过。保留既有技术栈、鉴权、加密、公共画廊窗口及资产保留策略；不调用真实付费模型、不执行历史账户/媒体清理、不将业务数据复制到验收库。

### 6.1 领域实现与证据等级

| 编号 | 本轮实现位置与变化 | 当前证据 / 尚待独立验证 |
|---|---|---|
| F01—F02 | `services/agent/provider-stream.ts`、`provider-adapters.ts`、`languageClient.ts`：非 SSE 正文提取、显式终态、活动计时和受理不确定时不自动再 POST | Agent 治理最终 13 条及稳定范围 68 条独立定向通过；真实 PG runtime 8 条与 BullMQ workflow 9 条通过，不冒充真实供应商协议验收 |
| F03 | `languageCapabilities.ts`、`providerConfiguration.ts`、`languageModelConfig.ts`、配置路由及前端 `ModelCapabilityFields.tsx`：逐模型配置与验证记录；搜索要求 `nativeWebSearch=true`、`verified`、`web_search` 动作与实际协议匹配；未显式指定时默认 auto 但未验证不启用 | 前端完整套件和后端新增 13 条能力/安全 fixture 通过；后端旧契约升级后另 31 条定向通过；真实供应商能力未探测，手工记录与实际探测不可混称 |
| F04—F05 | `agent/message-state.ts`、`reply-sources.ts`：结构化来源、事件关联、全量尾部、跨 chunk 清 URL；代码保真；只缓冲不完整 URL/Markdown/围栏，普通单行正文可及时释放 | 新增治理 13 条离线 fixture 与既有定向通过，包含 14 条来源全量、跨片 URL、代码围栏、非 SSE、失败/EOF 单 POST；真实供应商来源/响应分布未验证 |
| F06—F07 | `agent/contracts.ts`、`turn-service.ts`、`session-service.ts`、`runtime.ts`、前端 `agentEventReducer.ts`：服务端 revision / UTF-16 offset、结构化取消、缺口 GET 补偿、终态清活动。`queue/generationEvents.ts` 先按 DB 真实状态同步关联缓存/父版本再通知，重复不增版、迟到状态不回退 | 前端完整 501 条及后端 13 条治理专项通过；父版本可靠接线另 9 条通过，包含心跳续 lease 导致旧 CAS 失败后重读；最终真实 PG 父版本并发补验 3/3 通过 |
| F08 | `modules/video/videoSubmission.service.ts`、`routes/video.ts`：本地受理、请求键/指纹、未知受理保守回读 | 视频 5 条离线故障注入通过；独立真实 PostgreSQL + 本地 HTTP fixture 集成已证明受理 ID 落库失败、重启同键复用、异参 409、unknown 不退款 |
| F09 | 配置序列化和 `ProviderEditor.tsx`：只返回 configured / hint，已存密钥不回填；留空保留、显式 clear | 管理员旧测试已按新安全要求修订；不执行真实密钥轮换 |
| F10 | `generationQuota.ts`、`generation.ts`、`requestFingerprint.ts`：事务内动作权限、串行化与有限重试、完整请求指纹、原日退款 | 核心离线测试通过；真实 PostgreSQL 验证最后 1 额度 20 并发只有 1 次成功、其余 19 个 429，权限事务复查、跨日/重复退款通过；不扩大为全部图片/Agent 计费路径均已真实并发验证 |
| F11 | `modules/tasks/**`、`modules/video/**`、`providerConfiguration.ts`、`galleryQuery.ts` 与前端领域文件 | 限本轮职责提取，原路由与兼容字段保留；前端完整 501 通过，后端完整快照与后续定向修复分别记录，整体发布未放行 |
| F12 | `api/tasks.ts`、`features/tasks/**`、`AssetActions.tsx`、`assetHandoff.ts`：本人任务抽屉、分页/回原位置、安全参数和内存资产交接 | 前端任务专项通过；本地静态产物 + API fixture 浏览器在 320/390/1440 视口通过无横向溢出、抽屉可见、未知受理无重发、焦点恢复、来源导航检查；0 写操作、0 外联。主理人复看移动/桌面抽屉截图，未见重叠。非真实后端端到端 |
| F13 | `utils/logger.ts`、`requestLogger.ts`、Agent 活动与摘要 UI：真实活动、结构日志与脱敏 | 前端完整套件含无伪思考用例，后端治理专项含递归凭据/私有 URL/附件正文脱敏通过；生产追踪完整性与容量未测 |
| F14 | `accountDeletion.ts`、`chatAttachments.ts`：附件原件和预览进入 durable manifest，提交后幂等清理；仅当前/显式受信历史根可清，记录 canonicalRoot | 新增隔离 fixture 证明根外同 UUID 文件不删除、原件/预览删除后缺文件可幂等重试；旧账户回滚/部分清理恢复在 foundation/账户测试中验证。禁止真实或历史清理；Windows symlink 平台用例仍未通过 |
| F15 | `galleryQuery.ts`、`routes/gallery.ts`、`GalleryPage.tsx`：组合筛选、稳定游标与保留文案 | 最终查询键为 `tag/prompt/model/createdFrom/createdTo/lifecycle`，兼容旧 `search/from/to`；原画廊 77 条定向合同复验通过，兼容旧 UUID 游标，AND 交集保持归属/窗口/kept 规则 |
| F16 | 两端安全测试入口、`quality.yml`、fixture 路径及隔离迁移/运行时集成脚本 | 安全入口最终 10 条、CI 合同 15 条通过；前端完整 501 通过，两端最终构建通过，隔离迁移/运行时集成通过；后端最后完整快照失败及 3 条 Windows 平台限制保留，总发布门禁不通过 |
| F17 | `videoGenerationLifecycle.ts`、运行状态与任务 UI：数据库 poll owner/epoch/租约；调用并发作用域与查询租约分开，成本未知 | 离线与真实 PostgreSQL 的唯一持有、过期接管、stale epoch 不能改终态或释放新租约断言通过；不冒充真实供应商计费或生产多实例负载验证 |

### 6.2 已取得的独立证据

- 后端核心最终定向：Core 16 + Video 5 + Tasks 3，合计 **24 条通过**；这是离线合同/故障注入，不是真实数据库并发。
- 前端 QA 最终完整 `npm test`：**57 文件、501 条通过，0 失败 / 0 跳过 / 0 pending / 0 unhandled，failedModules=0，退出码 0，父子 IPC 真实统计一致，stderr 为空**。此前首轮虽 501 条通过仍有未 mock XHR；补 HTTP fixture 后的第二轮被新守卫在 Node 环境引用 XMLHttpRequest 的错误阻塞，增加 `typeof` 保护后才取得本条最终完整结果，历史失败不抹除。主体历史 139 条及元数据补丁 42 条与完整套件重叠，不重复相加。最新前端类型检查退出码 0；限定补丁 lint 0 错误、0 告警。
- 安全入口最终 10 条边界测试通过，CI 合同 15 条通过。Windows 后端完整集合按每 8 文件新进程、批内 threads 隔离原生库生命周期，Linux 保留 forks；每批实际模块数须与发现文件数相等。零用例、未处理错误、失败模块、丢失子进程真实 IPC 统计或中间批次失败均不可能被后续成功覆盖。
- 隔离 PostgreSQL 空库和旧结构升级库：validate、deploy、重复 deploy 均退出码 0；旧列定义、合成正文/trace、fixture 密文保持；默认 revision/textOffset 为 0、requestHash/验证记录为空，NULL 视频请求键允许多行。**未应用到业务数据库。**
- Linux 只读源码、无网络容器中，安全扫描器边界 61 条及独立更新器 unit 112 条全部通过；主机图片 Python 适配器 17 条通过。Windows 原始执行受链接权限和 POSIX/Unix socket 差异失败，已如实保留，未改安全规则或跳过测试。上述结果不等于完整 Semgrep 扫描或 Docker 更新/恢复演练。
- 两端依赖版本与锁文件未主动升级；原工作区未提交改动保留。业务容器、本次业务迁移和真实模型调用均未执行。

### 6.3 验收、构建与回退边界

- 前端旧构建曾因清理 `dist` 被安全检查阻止，不记成功。经用户明确授权，QA 使用原 Vite 配置的 build 分支、`envDir:false`、`emptyOutDir:false`，在前端 cwd 完成非清理构建：2133 modules，退出码 0，产物 `.verify-full-20261029/frontend-dist-xgYIU1`。旧 `dist` 完全未删除，新产物保留；该证据不等于默认清理构建路径已通过。QA 独立前端 tsc 退出码 0；全端 lint 187 文件、0 错误、114 告警，较实施前 111 条增加 3 条，未关闭规则。
- 独立专用 PostgreSQL / Redis 集成已取得：Agent runtime 8/8、BullMQ workflow 9/9、优化场景 6/6。优化脚本首次因测试数据缺必填 `imageUrl` 失败，补 fixture 后单独重跑取得 6/6；20 并发额度、视频未知受理/重启复用、共享租约、本人分页与跨用户 404 均以真实数据库及本地上游 fixture 断言，不访问真实供应商。父 revision 同步最终真实 PG 补验另 3/3 通过：20 个同态并发仅增一次父版本、迟到 running 不回退、跨用户污染关联不改父子状态；正文与 UTF-16 offset 不变。
- 后端第一轮完整 unit 遇 Windows native 线程退出且没有真实汇总，记失败。改为每 8 文件新 Node 进程且不遗漏发现集合后，第二轮完整快照 **87 文件、1245 条：1211 通过 / 27 失败 / 7 opt-in 跳过，pending=0、unhandled=0、failedModules=4、缺失摘要文件=0，退出码 1**。其中 24 条为画廊旧 mock/游标断言差异，保持原用例修复后定向 77/77 通过；其余 3 条是 Windows 创建符号链接 EPERM、未进入安全断言，保留未通过、不跳过。后续增量定向与完整快照分开，不将它们相加或宣称最后整套全绿。后端构建退出码 0，全端 lint 241 文件、0 错误、288 告警（原 241，增加 47）；SQLite foundation 60/60、无跳过通过，不代替 PostgreSQL 集成。
- 固定规则真实 Semgrep 自检通过；源码快照扫描 634 文件得到 97 项发现，57 项与原精确审查匹配，40 项转独立复核。复核发现学习参考图入口按 `jobPayload contains URL` 授权可被用户正文引用混淆，已实际改为 `studyReferenceAccess.ts`：原始路径严格 canonical UUID.webp → 按资源 ID / 非 discarded 精确取记录 → `study.referenceUrl` 精确相等 → 原访问令牌/公开规则。工程最终新增 71 条 helper + 真实 HTTP 临时文件测试通过，QA 独立复验同样 71/71，另个人访问既有 5/5 与父版本 9/9 同次合计 85/85、无失败/跳过/pending/unhandled，最终源码 tsc 与 build 均退出码 0。限定 3 文件 lint 0 错误/0 告警。未将此真实授权缺口写为误报，也未回填历史媒体。独立复核后精确审查记录从 89 条维护为 91 个唯一 rule/path/位置，绑定全文件及 supporting guards SHA，无通配、禁规则或批量刷指纹。冻结源码最终真实扫描：**638 文件、97 命中全部与逐项审查匹配，未审查 0，`blocked:false`、退出码 0**；不是“零告警”，也不替代运行时授权测试或全部安全认证。报告：`.verify-full-20261029/security-locked-j4medv5u/reports/scan/`。前一快照误抓编辑中途的无效 JSON 导致门禁 exit1，已保留，不复用其结果；最终快照先完整解析清单并校验全部源/guards 后才执行。
- 最终独立增量验收 `mJvtBL` 为 3 文件 85/85（学习引用 71、个人访问 5、父版本同步 9），无失败/跳过/pending/unhandled；最终后端 `tsc --noEmit` 与正常构建链 `k69lw3` 均退出码 0。真实 PG 父版本补验 `lgFzlV` 为 3/3，最终 runner 聚合边界 `ch1kIG` 为 10/10。这些是最终增量证据，不覆盖之前完整后端失败快照。
- **最终 QA 发布判定仍为 `IS_PASS:false`**：后端最后完整快照退出码 1；画廊后续定向已修，但 3 条 Windows symlink EPERM 未进入安全断言，未取得最终完整全绿；最终冻结源码静态安全门禁已通过（638 文件、97 条精确审查匹配、0 未审查），但它不覆盖这些运行平台测试，也不能单独授予发布准入。未运行真实付费供应商、生产负载或业务部署，不以构建/Mock/CI 合同替代这些边界。
- 唯一新迁移为 `backend/prisma/migrations/20261029_full_optimization_expand/migration.sql`，只扩展列/索引；禁止修改旧迁移、reset、删卷或破坏性 down migration。回退优先停止读取新增字段/入口并使用已备份镜像；不删除新审计数据或重算历史配额。
- **当前结论：F01—F17 主要实现和本轮独立验收已交付，发布门禁仍未全过，未部署。** 最后完整后端快照非全绿，修复后的增量测试不替代最终完整运行；3 条 Windows 符号链接平台用例需在具备相应权限或兼容 Linux 开发依赖的环境补证。禁止 reset/删卷、忽略失败或自动跳过这些用例换取发布绿灯。
