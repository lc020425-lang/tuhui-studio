# 正式创作前端实施与接线说明（P2/P3）

更新：2026-09-06。目标工作区：`D:/Projects/ai-drawing-platform`。

## 本次改动范围

仅写入：
- `frontend/src/pages/CreateStudioPage.tsx`：保持原有命名导出，原 `/create` 路由无需改动。
- `frontend/src/features/creation/`：正式工作区组件、局部请求封装、传输类型、请求生命周期、选择器、方向编辑与历史快照、作用域样式。
- `frontend/tests/creation-workspace.test.tsx`：模拟 Axios adapter 的行为测试。
- 本文档。

未修改共享 API、App、store、schema 或其他人的代码；未提交、推送、连接生产、读取 `.env` 或调用模型。旧页面备份由主线程管理，没有读取旧草稿并转存到新输入。

## 已实现的真实流程

1. 分页读取真实项目，创建项目；按项目读取/创建方案，创建必选真实平台与名称。创建请求没有 `stage`、草稿、所有者字段。方案列表只作身份与摘要用途，不读取旧 `requirements/draft`。
2. 正式需求与产品事实始终来自 `GET /api/creation/schemes/:id` 的 `inputs`。方案名称、可见范围、平台与输入通过正式 PUT 保存。允许空需求、无素材、无个人规则、无模型保存。
3. 素材复用现有 `features/assets/api.ts`、`AssetImage` 与验证工具。列表仅为最新版本摘要；用户展开“查看版本与预览”后才调用认证 `getAsset` 获取完整版本列表，未展开的卡片不触发详情或图片请求。保持已选 ID，不自动选择详情首项/最新版本；详情 401/403/404 清除版本和预览，不回退旧列表版本。支持服务器搜索、分页、具体 AssetVersion 选择及真正 multipart 上传；最大 5 MiB，最多 8 个不同版本，角色默认 `product-subject`，可调整为 `product-detail` 或 `scene-reference`。
4. 保存只发送 `assetVersionId/role/description`。契约字段名是 `description`，UI 将其标为“本次用途说明”；不是素材库说明，也不发送客户端构造的 referenceId、Blob URL、Base64、路径或素材快照。服务器创建不可变引用。
5. `available:false` 素材仅显示安全占位，预览按钮禁用，不获取详情或图片；依赖警告阻止策划/采用。每个可用引用有独立“预览素材”只读对话框，重新认证读取详情并按 `assetVersionId` 查找确切版本，不用详情首项替代。精确版本缺失或失权时不显示图片；复用 `AssetImage` 的受保护 Blob 与撤销机制，不渲染原始 DTO URL。服务器刷新/保存回执替换临时缓存，不以旧缓存覆盖失权后的遮蔽数据。预览不改变父级草稿。
6. 个人规则使用现有 `/api/skills` owner/admin 授权列表、版本分页与具体版本读取接口。工作区默认只显示所选名称、版本与 ID；通过“查看本次规则”打开可滚动的只读对话框检查八部分内容，不让完整文档把保存动作推到页面下方。关闭查看不影响脏输入；保存仍只发送 `skillId/versionId`，无需配置模型。不读取或隐式应用偏好；不可读规则不展示快照。
7. 规划模型只来自 `/api/creation/catalog`。不访问旧模型推荐、provider 默认模型或假模型列表；catalog 为空或刷新失败时禁用策划，仍能保存原绑定。已保存但不在 catalog 中的绑定明确显示不可用，不静默替换。正向多模态能力判定由服务端目录负责。
8. 策划前置条件用真实状态清单展示：是否保存、是否有非空需求、主体/引用数量、是否明确选中配置模型。实际请求仅发送 `{revision, requestKey}`，UUID 每次明确发起时生成一次；没有安全 UUID 就不发送。HTTP 等待为 90 秒，接受契约中的 200 回执。
9. 正式工作区 GET 可在长 POST 等待期间发现运行；等待/已发现 running 时只轮询 GET（2.5 秒），不重发模型请求。方向编辑器打开期间暂停轮询和 reconnect 自动读取，关闭后按真实运行状态恢复。请求发起与响应落地均检查当前草稿状态和单调编辑 epoch，避免在途读取覆盖后来产生的修改。不显示百分比、模拟进度、模拟成功或客户端推进的阶段。
10. 未知传输结果保留原请求标识，要求用户显式刷新核对；完成核对且没有进行中运行后，仍须再次确认才能以**新 UUID** 发起新请求。没有自动重试、模型替换或相同请求的静默重放。
11. 展示当前与历史方向的色调、背景、光线、构图、用途、提示词、风险、警告和来源冲突。过期输入、依赖变化、未保存内容、冲突均阻止采用。原样/编辑后采用都保留真实 runId/directionId；仅在成功的服务器 WorkspaceView 回执到达后显示已采用状态。
12. 历史记录分页与私有输入快照使用 `/plans` 和 `/plans/:runId`。旧记录可回看，当前输入版本的可用记录可回到主区采用；历史 Skill 遮蔽字段被尊重。
13. 采用方向后的试样区只呈现已保存文字选择和“持久图片任务尚未接入”。没有生图按钮、图像尺寸/质量等不生效参数、整套配置/结果动作或可点击的阶段跳转。没有 `/generate`、`/prompt/multi-scene` 或 `Promise.all` 生图路径。

## 状态与安全边界

- 角色、权限、用户、token 变化会同步使旧请求失效。项目和方案拥有单调 epoch，A→B→A 不会复活旧请求；选项查询、弹窗与预览请求都有取消/迟到响应保护。
- 工作区 GET 或写入回执返回 401/403/404 时清除旧私有内容并撤销旧请求，同时撤销过时的路由离开确认；之后迟到的回执不能恢复旧页面。显式刷新可以重新进行授权读取。失权取消旧导航意图，不代表批准自动离开。
- 项目/方案切换、项目翻页、刷新、打开新建流程和关闭有修改的编辑/上传对话框保留有界确认。路由离开统一使用已安装 React Router 7.18.2 的 `useBlocker`，覆盖链接、程序化 PUSH/REPLACE、真实 history POP 后退/前进及同路径查询切换；已移除旧 anchor capture，没有导航上下文或 history monkeypatch。谓词在导航时读取当前会话、有效 scope 和 dirty ref，包含方向编辑草稿，注销/token/角色/权限变化不被旧草稿拦住。取消 `reset()` 保留原 URL、选择、草稿和焦点；只有用户明确确认才清 dirty、撤销旧 workspace 请求并 `proceed()`。内部已确认切换先清 dirty，不触发第二次路由确认。浏览器硬刷新/关闭继续使用检查有效 scope 的 `beforeunload`。
- 确认承接旧草稿仅在未 managed 且 `legacyDraftPresent` 时启用首次保存的 `adoptLegacy:true`，不自动导入原草稿。
- URL 只写入选中的 `projectId/schemeId`，用于重新打开后 GET 恢复；兼容合法 UUID 的旧 `?project=ID`，存在规范 `projectId` 时优先使用规范字段，不在冲突/非法字段之间悄悄回退。内部切换构造只含两个规范 ID 的查询串，去除别名、stage 和其他参数。已提交的路由查询变化通过新的 workspace epoch 同步选择，取消的导航不读取新方案；即使目标 ID 相同，明确确认丢弃后也重新加载而不留下失去保护的旧稿。任何 URL `stage` 值均不用于 UI 状态；不把草稿写入 localStorage/sessionStorage。
- 样式使用 CSS module 与 `StudioUiScope`，不改变全局主题。桌面双列、窄屏单列；弹窗复用 Radix Dialog 的焦点约束、焦点返回、Escape 和可滚动正文。

## 验证

新增 `frontend/tests/creation-workspace.test.tsx`：76 项（原 38 项 + 21 项路由/别名回归 + 10 项素材版本/预览/规则查看回归 + 7 项后台读取竞态回归），按红测→最小实现→绿测迭代。全部测试现使用真实 `createMemoryRouter/RouterProvider`，不再使用 `MemoryRouter`。所有 API 请求由本地假 Axios adapter 接管，未知请求直接失败，不连接真实后端、不访问模型。

最终回归命令：

```text
node scripts/test-local.cjs frontend tests/creation-workspace.test.tsx tests/assets-api.test.tsx tests/skills-library.test.tsx tests/studio-ui.test.tsx tests/app-route-admission.test.tsx
node frontend/node_modules/typescript/bin/tsc --project frontend/tsconfig.json --noEmit
```

已验证 5 文件、144 测试通过，类型检查通过。安全 runner 的执行证据保存在 `.local/test-runs/`。测试涵盖精确载荷/ID/角色语义、无模型保存、旧草稿承接、长请求幂等标识与恢复、重复点击、冲突与修订、编辑后选择、禁止假阶段、分页版本/上传大小、关闭取消、角色/token/项目/方案切换、迟到响应失权和私有规则遮蔽。

## 主线程接线与明确剩余边界

- 后端路由和迁移由主线程维护；本切片只消费约定接口。`/plans` 的新建/同键结果均为 200；未对 HTTP 201 作业务分支。
- 素材 `available` 标志已处理；主线程已同步后端 `WorkspaceView.references` 为 `MaterialView[]`，前端同样使用带 `available:boolean` 的 View 类型。
- 路由 blocker 的接线前提是 data router。主线程负责并已将入口切换到 `createBrowserRouter` + `RouterProvider`；本切片仅在 creation 内使用 `useBlocker`，没有修改 `main.tsx`、App、共享路由或依赖。实际运行版本保持已安装的 `react-router-dom 7.18.2`。Back/Forward、程序化导航和同路径查询切换已纳入通过的真实 memory-history 测试，不再是待接入项。
- 本线程验证的是假适配器下的前端行为和类型兼容。主线程另于 2026-09-06 报告 IAB 实机联调通过：真实文件选择、上传引用与无模型保存到 revision 2/inputRevision 2，脏事实 Back 取消保持内容，精确素材预览和折叠规则查看，以及 390×844 / 1366×900 布局和 Escape 焦点返回。本线程未执行或重复这些真实数据操作；主线程报告未创建 live plan 行或调用模型。
- 持久图片任务、试样实际生成、整套配置与结果仍不在本切片；必须由后续真实任务实现接入，不能解除静态阶段边界来冒充完成。


## 最终审查增量与冻结（2026-09-06）

仅追加必要的后台读取/方向草稿竞态修复，没有扩展功能或调整已验收布局：

- **调度边界**：方向编辑器打开即暂停自动 GET，包括未修改状态；请求发起处再次检查实时 ref，防止旧计时器或 reconnect 回调越过新编辑状态。
- **落地边界**：读取记录开始时的编辑 epoch。模型、素材用途、需求、旧稿承接或方向编辑在读取期间改变后，旧成功响应不替换草稿，也不提高本地基准修订；下一次保存仍使用原修订，让服务器进行并发冲突校验。
- **聚合 dirty**：`accept()` 清理已接受的输入草稿时保留 `editDirty`；输入更新也合并方向 dirty。只有编辑器明确取消、完成采用、上下文明确离开或权限撤回后才清理对应编辑标志。
- **结果语义**：读取区分 applied / deferred / failed。因保留编辑而暂缓刷新不冒充传输失败，不触发模型重试。
- **权限例外**：在途 401/403/404 仍清除旧私有内容及过时的离开确认，不因草稿保护保留已失权数据。
- **回归证据**：76 项创作测试、5 文件共 144 项联合回归、前端 TypeScript 检查通过。最终测试证据：`.local/test-runs/2026-09-06T15-09-51-463Z-40184/summary.json`。

本切片在必要修复及最终验证后冻结；未更改后端、共享接口、主入口、依赖或真实模型配置，未提交/推送，也没有模型调用。

## F5 接手检查点（2026-09-06）

- 主线程接管 F5 生产修复：新建/素材弹窗 dirty 与 pending 状态应按来源 OR 合并到页面 blocker 和 beforeunload。本线程停止生产文件编辑，不回滚已有实现。
- `frontend/tests/creation-workspace.test.tsx` 保留原 76 项及新增 25 项 F5 测试；不再扩展矩阵、跳过测试或放宽断言。F5 补丁前的红测证据在 `.local/test-runs/2026-09-06T15-33-39-181Z-15108/`，主线程补丁完成后需再次运行，不把之前的通过记录当作 F5 已通过。
- 已修正 5 处严格测试类型错误：Axios adapter 保存变量采用 `AxiosRequestConfig['adapter']`，四处导航调用先将 string/number 分支收窄再调用重载。
- 严格源码 + 全部前端测试类型检查已通过：`node frontend/node_modules/typescript/bin/tsc --project .local/refactor-verification/tsconfig-tests.json --noEmit`。
- 接手后的本线程修改仅限测试与本文档；F5 生产代码仍由主线程独占。
