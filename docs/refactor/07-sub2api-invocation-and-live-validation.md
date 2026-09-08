# Sub2API 调用绑定与真实生成验证（2026-09-07）

> 历史阶段记录：下文描述当时的实现与验证，不是当前环境或发布状态。当前功能见[功能状态](../features.md)，正式发布见[v1.0.0 记录](11-first-release.md)；凭据、账号、目录与测试数字不能跨阶段套用。


## 当前结论

已把“仅导入无 Key 草稿”的流程补成集中调用绑定。用户的三个绘图配置已绑定到所选 Sub2API 管理员账号 #1 的两个分组调用凭据，并在本地保存、启用；无需逐模型手填 Key。

在后续合法默认基线（1024×1024 / medium，不额外附加 seed）下，三个配置均返回了真实文生图结果，标准路由的图生图也返回了真实结果。**这是快速生图入口的调用验证，不是完整产品、严格尺寸试样或 4K 原始输出验收。**

## 真实请求记录

自动测试始终使用隔离 fixture / 模拟上游。下表是用户另行明确授权的真实请求，使用合成提示词或合成参考图，不是真实商品素材。

| 配置 / 模式 | 请求尺寸 / 质量 | 实际结果 |
| --- | --- | --- |
| 2K 组 gpt-image-2 / 图生图，早期探测 | 2048×2048 / low | 失败：暂无可用兼容账号 |
| 2K 组 gpt-image-2-exact / 图生图，早期探测 | 2048×2048 / low | 失败：暂无可用兼容账号 |
| 4K 组 gpt-image-2 / 图生图，早期探测 | 4096×4096 / low | HTTP 502，结果按未知处理，未自动重发 |
| 2K 组 gpt-image-2 / 文生图对照，早期探测 | 2048×2048 / low | HTTP 502，未自动重发 |
| 标准路由 / 文生图默认基线 | 1024×1024 / medium | 成功；实际 PNG 1254×1254，已完整解码 |
| 标准路由 / 图生图默认基线 | 1024×1024 / medium | 成功；实际 PNG 1254×1254，参考图参与实际 multipart 请求 |
| exact 路由 / 文生图默认基线 | 1024×1024 / medium | 成功；实际 PNG 1024×1024 |
| 4K 路由 / 文生图默认基线 | 1024×1024 / medium | 成功；实际 PNG 1024×1024，不能据此称为 4K 验收 |

累计 **8 次真实模型请求：4 成功、4 失败**。另有一次本地服务已停止时的尝试，连接被拒绝且数据库无对应任务，已确认未进入模型调用，不计入上述八次。所有请求均有独立标识，没有对未知结果自动重发。**未出图不等于未扣费；费用以上游账单为准。**

早期探测与后续基线的尺寸、质量、额外参数和时间均不同，不能声称 seed 是早期 502 的唯一原因，也不能把早期失败描述为模型永久不可用。

真实调用与证据仅保存在 Git 忽略目录 `.local/refactor-verification/sub2api-binding/`：
- `real-image-run.json`、`real-text-probe.json`：早期四次失败。
- `real-default-after-start.json`、`real-edit-default-baseline.json`、`real-remaining-defaults.json`：四次成功。
- `real-default-baseline.json`：未到达模型的本地连接失败及只读核对结果。
- `verified-output-comparison.png`：四张真实返回图的缩略对照，原图未改写。
- `live-final-proof.json`、`actual-size-record-verification.json`：数据库、原素材和实际尺寸核验。

## 已落地的代码修复

### 1. 一次绑定、本组复用
- 上游仅调用所选分组的凭据读取 GET 接口，不创建 Key、不修改账号/分组/额度/设置。
- 浏览器只收到账号 ID、Key ID、状态和生成的显示标签，不收到调用 Key、原始账号邮箱或任意上游错误正文。
- 管理员角色、本地配置修订、所选账号/Key、过期/额度状态、网络访问策略均在读取和保存阶段核对。
- 本地共享绑定加密保存；旧供应商适配层使用按 provider 作用域加密的副本。显式绑定时同组兼容供应商一起启用，未来导入复用当前绑定。
- 独立手填 Key 默认不覆盖；任一供应商地址/协议/模型不兼容时整组禁止绑定，而非静默跳过。
- 导入归属独立持久保存；目录替换前保留旧版本已有归属，避免模型从目录消失后漏更新绑定。
- 日期只接受规范格式并返回标准化值，避免把秘密或个人信息伪装成日期回显。正常使用时间/计数更新不当作 Key 轮换；真正凭据、权限或 IP 策略变化仍要求重新确认。

入口：管理后台 → 模型配置 → Sub2API → 配置调用绑定。已绑定的这三个配置不必再逐卡填写 Key 或保存启用；旧页面请先刷新，避免保存旧草稿。

### 2. 不擅自添加参数、不自动重复付费请求
- 未填写 seed 时保持缺省，不再生成随机值强行传给所有提供商。
- 显式 seed 保持原值；非法值在占用额度/创建任务之前拒绝。
- 生图 POST 最多发送一次；仅只读 GET/HEAD 保留适当重试。不能仅凭 Idempotency-Key 头就假定上游支持安全重放。
- 拒绝跳转，不把任意上游错误正文或凭据带到用户错误提示。

### 3. 真实尺寸与请求尺寸分开
- 保存环节回传真正编码文件的宽高；完成时数据库记录实际宽高，请求宽高另存入受控 diagnostics。
- 状态接口只投影已验证且与数据库一致的数值；旧记录、畸形或不一致数据不冒充实际尺寸。
- 快速生图完成卡片显示请求/实际尺寸；不一致只警告，不伪装生成失败，也不强行缩放来掩盖差异。
- 本轮第一张成功测试图已按校验过的原文件摘要仅修正元信息；PNG 原文件未改动。
- 将 1792×1024 和 1024×1792 的错误 16:9/9:16 标签改为真实 7:4/4:7，未修改任何已存请求像素。

### 4. Windows 后台服务与 Node PATH
- 隐藏原生 CIM 启动，使用 breakaway/no-window 标志，进程自己持有日志输出，降低工具终端结束时被一并回收的风险。
- 实际启动核对 PID、命令行、创建时间、当前用户 SID；保留原有端口、回环、数据库和安全停止检查。
- 修复 PATH 同时出现系统 Node 与工具内置 Node 时拼接路径的问题；只采用 PATH 第一项，不卸载或替换 Node。
- 没有创建 Windows 服务、计划任务、启动项或防火墙规则。机器重启后仍需按需运行开发启动命令。

## 主要修改文件

| 文件/模块 | 用途 |
| --- | --- |
| backend/src/sub2api/invocationKeys.ts、invocationStorage.ts、invocation.ts | 凭据读取、加密绑定、权限/修订保护 |
| backend/src/sub2api/importIdentity.ts、importRegistry.ts、service.ts | 原始分组归属、旧版本保留、后续导入复用 |
| backend/src/routes/sub2api.ts、utils/siteConfigSecret.ts | 绑定接口及私密配置键 |
| frontend/src/features/sub2api/* | 集中绑定界面、脱敏 DTO、会话/冲突保护 |
| backend/src/services/aiProviders/customOpenAICompatible.ts | 写请求不重放、跳转/错误正文保护 |
| backend/src/services/generation.ts、generationImageSize.ts、imageStorage.ts | 缺省参数和实际尺寸持久化 |
| backend/src/routes/generate.ts | 受控输出尺寸元信息 |
| frontend/src/features/generation/GenerationResultSize.tsx | 尺寸核验与可读提示 |
| frontend/src/api/index.ts、store/index.ts、pages/WorkspacePage.tsx | 尺寸数据贯通、保留请求、比例标签 |
| scripts/local-dev.ps1 | 隐藏独立启动、归属核对及 Node 路径选择 |
| 对应前后端测试、scripts/testing/local-dev-process.test.cjs | 失败先行回归和本地隔离验证 |

## 验证

- 完整运行 `.local/test-runs/2026-09-07T12-26-16-922Z-27800/`：工具 **132**、后端 **830**、前端当时 **595**、Foundation **81** 通过；后端默认跳过 12，由 Foundation 独立覆盖，套件有重叠。
- 最后比例标签调整后，前端再次全量 **596 通过**：`.local/test-runs/2026-09-07T12-42-48-865Z-42304/`。
- 前后端源码、前端全部测试、Sub2API 相关测试及新增生成参数/尺寸测试严格类型检查通过；旧自定义提供商测试的 DOM-only 类型已改为 Node fetch/Response 类型，相关 59 项再次通过。
- 前后端生产构建通过：`.local/refactor-verification/sub2api-binding/build-final.log`。
- 独立只读复核确认绑定旧版本归属保留、seed、尺寸贯通和 Windows 启动关键保护；不是全仓库安全审计或生产验收。
- 原有 **3 个正式素材版本**通过授权读取和摘要核验；SQLite integrity_check 为 ok、外键错误为 0。
- 本轮实际使用的秘密值对 Git 候选文件和日志的扫描未发现泄漏；真实环境、数据库、node_modules、本地图片/日志继续被忽略。

## 使用与边界

- 本地前端：`http://127.0.0.1:5173`；后台：`/admin-embedded?tab=providers`；快速生图：`/workspace`。
- 后端健康：`http://127.0.0.1:3001/api/health`。仅监听 127.0.0.1。
- 数据库仍为 `D:\Projects\ai-drawing-platform\.local\data\samples-2026-09-06T22-12-54-398Z.db`；没有新迁移或 reset，没有更换/覆盖数据库文件或删除已有业务数据。新增测试记录与本地绑定配置已明确记录。
- 项目目录下 `npm.cmd run dev` 启动，`npm.cmd run dev:status` 查看，`npm.cmd run dev:stop` 停止本项目已核验进程。日志在 `.local/logs/`。
- 没有新增依赖、改安装脚本批准策略、改系统 Node、操作 WSL/Docker/Sub2API 容器、操作生产或其他项目，也没有自动提交、推送、发布。
- **仍未完成/未验收：**真实商品保真；exact/4K 路由的完整图生图矩阵；真实 2K/4K 像素输出；严格尺寸持久试样与真实规划模型联合验收；整套、精修版本、审核/导出、Lsky 和生产发布/回滚。当前没有用假策划数据去解锁这些阶段。
