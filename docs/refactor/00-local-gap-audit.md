# P0：本地项目地图与差距核对

> 历史阶段记录：下文描述当时的实现与验证，不是当前环境或发布状态。当前功能见[功能状态](../features.md)，正式发布见[v1.0.0 记录](11-first-release.md)；凭据、账号、目录与测试数字不能跨阶段套用。


## 核对基线

- HEAD：`3c73b2c92f163633454a378914d900080ffaad97`，唯一提交是“import current source baseline (refactor in progress)”。没有依据服务器口头进度假定本地已实现。
- 前序 Windows 环境修复尚未提交，补丁和未跟踪文件副本已保存到 `.local/refactor-baseline/`。当前分支 `feat/local-commerce-refactor-20260906`，未提交、未推送。
- Node 24.18.0 / npm 11.16.0；前后端已有依赖。新审计均 0 项；安装脚本默认禁用且无未审查包。
- Vite 127.0.0.1:5173、后端 127.0.0.1:3001 可用；没有模型 Key。现有开发库不是空文件，不能覆盖/reset。
- Docker Engine 29.6.1 可访问；这里只检查引擎版本，没有操作现有容器或卷。镜像构建/容器运行尚未验收。

## 精简项目地图

| 区域 | 当前文件 | 实际作用 |
|---|---|---|
| 前端入口与会话 | `frontend/src/App.tsx`、`store/index.ts`、`api/index.ts` | React 18、Zustand、路由/权限包装与 API；业务 API 和状态仍较集中 |
| 现有壳层 | `components/layout/AppLayout.tsx`、`styles/globals.css`、`styles/studio.css` | 已有导航和主题；跨页面覆盖及 !important 层叠较重 |
| 创作页面 | `pages/CreateStudioPage.tsx` | 五阶段外观和部分真实 API，但未构成可靠的完整流程 |
| 旧能力 | Workspace、ProductSuite、Canvas、Gallery、AdminDashboard 页面 | 保留旧生图/工坊/画布/图库/管理入口，不随意删除 |
| 服务入口 | `backend/src/app.ts`、`server.ts` | Express API、存储入口、启动恢复与维护/退出 |
| 身份与权限 | `middleware/auth.ts`、`routes/auth.ts`、`routes/userAuth.ts` | Admin/User 分表、两个令牌，与要求的统一身份有差距 |
| 平台/项目/方案 | 对应 routes、platformRepository、productProjects、creationSchemes | 部分真实 SQLite CRUD/revision；方案状态机未接入生产调用 |
| 生成及存储 | generation、aiConcurrency、agentOrchestrator、imageStorage、imageLifecycle | 有逐图记录，但队列/Agent 父任务依赖进程内存 |
| 数据 | `backend/prisma/schema.prisma`、29 个迁移 | 尚无正式资产版本/引用、个人 Skill、邀请、审核和持久任务图结构 |
| 交付 | Dockerfile、compose.yaml、docker-entrypoint.sh | 已有多阶段/非 root/健康检查；缺少完整更新演练、工作流和实测记录 |

## 基线差距（检查时状态，不是完成宣称）

| 需求 | 状态 | 证据/关键差距 |
|---|---|---|
| 统一账号/兼任角色/邀请 | 未完成 | `routes/userAuth.ts:54–137` 按同名关联甚至接受同名 User 密码修改 Admin；管理员与成员停用/会话不一致 |
| 平台 CRUD、SKU 唯一、项目私有过滤 | 部分已有 | platformRepository/productProjects 和隔离测试有真实基础；成员、规则语义/快照、交接未完成 |
| 方案阶段和输入失效 | 未完成 | `creationSchemes.ts:64–81` 可接受任意有效 stage；`creationWorkflow.ts` 的校验仅有 helper 测试而未被业务调用 |
| 正式资产/结构化引用 | 未实现 | 只有 GeneratedImage；CreateStudio 上传变 Data URL，保存时又过滤；引用是 URL 加 @名称 |
| 个人 Skill/版本/偏好确认 | 未实现 | 当前共享站点 Skill 和管理员编辑；新页面选中的 Skill 不进入规划，旧 ProductSuite 的 Skill 则确有应用 |
| 五阶段可靠创作 | 不完整 | 规划前未先验证项目/平台；选中试样未作为真实图片输入；整批 Promise.all 后保存；结果覆盖旧轮次 |
| 模型契约/参数 | 不完整 | 参数按钮无动作；静态尺寸/质量未按能力限制，1792×1024 仍标作 16:9 |
| 私有图库权限 | 有风险 | gallery 列表/详情可能返回其他人的私有图片和带访问 token 的 URL；需统一查询前过滤 |
| 清理/保留并发 | 有风险 | imageLifecycle 先删文件再条件更新；批量保留可能部分更新后报错 |
| 持久调度/三层并发/幂等 | 未实现完整协议 | 队列和 Agent 父任务在内存，启动把 pending/running 标失败；无持久 lease/attempt/客户端幂等；存储失败不能单独恢复 |
| 维护 uncertain | 有风险 | disconnected response 可把 uncertain 锁存，缺少处理完成后的可靠对账 |
| 审核/独立精修版本/导出 | 未实现 | kept 不是业务确认状态；没有完整负责人授权、确认记录或版本血缘 |
| 手机 | 部分已有 | 当前底部是可点击的生图/资产链接，但未按权限过滤；参数底部抽屉缺失 |
| Lsky | 未实现 | 需实际部署版本/API 文档；现在不能猜认证或响应，继续保留本地存储 |
| 30 用户与发布 | 未验证 | 配置上限/现有 unit tests 不证明并发；没有本次 Docker 运行、恢复/发布演练 |

## 当前界面证据

本轮实际登录后，在 1366×900 和 390×844 请求视口检查创作页，图像保存在 `.local/refactor-verification/ui-before/`。

1. `create-desktop.png`：旧暗色主题与新白色卡片冲突，标题/说明对比度低；导航未按目标岗位工作流分组。
2. 实际点击“生成参数”后没有 Dialog、菜单或参数输入出现，不是仅凭源码推断。
3. `create-mobile.png`：有真实底部链接，但创作上下文和旧全局样式仍需整理；完整浮层/键盘验收尚未做。
4. 本轮 UI 证据只覆盖这些状态，不用 HTTP 200 或 bundle 文本代替完整流程验收。

## 参考许可与实施决策

官方仓库 `csyqlz/VOZEB-PRO` 的 LICENSE 为 Business Source License 1.1，包含商业使用约束。只借鉴分组导航、集中创作框、统一浮层与浅色细边框等交互思路；不复制其源码、品牌或无关功能。记录见 `.local/refactor-verification/reference-license.json`。

顺序调整：先建立可复用隔离测试并收紧数据/权限风险；UI 基础可独立并行。资产、身份和权威状态机先于新的收费生成流程接入。Lsky 实际部署文档在该接入阶段需要用户补充非秘密版本信息，不能因此臆造协议或访问生产。

## 不可据以宣称完成的证据

- 现有平台/项目集成测试模拟了鉴权，不证明真实邀请、停用、角色和会话安全。
- Foundation runner 使用新库 `db push`，不是增量迁移与恢复演练。
- 7 个前端基线测试不覆盖五阶段、部分成功、参数、引用、导航与手机交互。
- 在无模型 Key 的环境中，真实出图与上游协议效果均未验证；后续只使用明确标注的模拟上游验收。
