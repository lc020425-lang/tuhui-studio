# 创作工作区 / 规划接口实施契约（已批准总规格的 P2/P3）

当前实现目标是正式需求/素材/Skill/文字规划/方向选择，不把缺少持久图片任务的试样阶段冒充可运行。所有 legacy draft 保留，旧客户端不能写正式阶段。本次不新增系统软件、不连接生产、不调用付费模型，测试使用明确的本机模拟适配器。

## 数据与安全决策
- CreationWorkspace 是方案的服务端权威状态；客户端不提交 stage。保存材料化输入增加 inputRevision 并使方向/试样选择失效，历史规划/方向选择不删除。
- 输入只存真实 AssetVersion/AssetReference/SkillVersion ID 和结构化快照，不存图片 Base64 或任意外部 URL。原文件仅在实际调用适配器前，重新授权并读取到内存。
- 规划调用只产生文字方向；规划运行先持久化并带幂等键。长 HTTP 请求即使客户端断开，服务端完成后仍持久化；重新打开可查最近运行。错误/中断不自动重复收费请求。它不是图片队列。
- 项目、平台规范变更或素材/Skill失权会阻止采用旧结果。个人 Skill 的完整快照只向当前有 Skill 读取权限的人返回，不能通过方案交接绕过 Skill 隐私。
- 前置校验后才调用模型：有效项目/平台、已保存输入、明确模型、文字要求和至少一份产品主体图；不丢主体图、也不把场景参考当产品事实。
- 同一方案最多1个进行中的规划，规划专用全局最多2个、每人1个（跨SQLite客户端）。不声称已满足整个旧系统/图片任务的三层并发目标。
- 规划JSON有严格结构/长度边界。源规则冲突要展示，不悄悄覆盖事实/平台必需要求；有未解决冲突时不能采用方向。

## HTTP（/api/creation，统一 User Bearer，workspace 权限）

类型以 backend/src/creation/types.ts 为准。错误使用已有 {error} 格式；400校验、401会话、403/404权限、409修订/输入过期、429容量。正文最大64KiB。

- GET /catalog -> {models:PlanningModel[],configured:boolean,message:string}。不返回Key/BaseURL。模型必须实际支持读图；未配置时 models=[]，不提供假模型。
- GET /schemes/:id -> WorkspaceView（未初始化为 revision=0/inputRevision=0，保留原要求；非owner/admin不返回完整工作区）。
- PUT /schemes/:id -> 保存并返回WorkspaceView。body={revision,name,visibility,platformId,inputs:CreationInputs,adoptLegacy?:boolean}。旧实验draft有内容时首次保存要求明确adoptLegacy=true，且原draft不会删除/自动转换。
- POST /schemes/:id/plans -> body={revision,requestKey:UUID}。规划请求只在点击时发送；同键相同请求返回原运行，不重新调用。返回200 PlanningRunView（包括同键原结果；长请求最长建议90秒）。请求中断/超时后通过GET工作区查询，而非自动重发。
- GET /schemes/:id/plans?page=1&pageSize=10 -> {items:PlanningRunView[],page,pageSize,hasMore}。
- GET /schemes/:id/plans/:runId -> {run:PlanningRunView,snapshot:PlanningSnapshot的私有Skill字段可能替换为{skillId,versionId,available:false}}。
- POST /schemes/:id/direction -> body={revision,runId,directionId,edited?:DirectionContent}，返回WorkspaceView；新建不可变选择，不能指定阶段/伪造方向来源。

方案创建/列表沿用 /api/schemes 和 /api/projects、/api/platforms；旧方案DTO新增 managed:boolean，stage只供摘要。正式状态以 WorkspaceView 为准。新建方案只允许requirements阶段。修改正式工作区后，legacy PUT /schemes 返回409。

## 前端约束
- /create 独立作用域重建，绝不把旧临时URL/Base64草稿直接转为正式输入；已有草稿需明确承接提示。输入切换有丢弃未保存确认，用户/项目/方案切换取消旧请求，A→B→A仍不能串数据。
- 项目与方案可选，创建方案必选平台和名称。用户可不配模型就保存资料/上传/引用/选择Skill。
- 真实素材选择/上传可用现有正式资产接口；输入保存时服务器生成本次用途的immutable引用。选择支持分页和版本；至少主体图一份才能请求规划。
- 个人Skill从 /api/skills 选具体版本；显示本次规则，不展示不可读取的其他人的Skill。
- 五阶段摘要保留，但不能随意点击跳步。已完成可回看；采用方向后进入试样准备，明确显示“持久图片任务尚未接入”，没有假的生图按钮/进度/图片。
- 规划结果卡包含色调、背景、光线、构图、用途、提示词和风险，可修改后采用；冲突阻止采用，回到修改需求。
- 不提供不生效的图像参数控件；当前可用的设置只有实际使用的规划模型与规则/素材。后续模型能力/图片任务作为下一阶段。
