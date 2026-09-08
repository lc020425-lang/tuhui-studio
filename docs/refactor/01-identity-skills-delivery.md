# 统一账号、成员交接与个人技能：本地交付记录

> 历史阶段记录：下文描述当时的实现与验证，不是当前环境或发布状态。当前功能见[功能状态](../features.md)，正式发布见[v1.0.0 记录](11-first-release.md)；凭据、账号、目录与测试数字不能跨阶段套用。


日期：2026-09-06。**这不是完整产品重构完成或生产可发布声明。** 原总规格和剩余范围没有被缩小。

## 本次已落地

1. User 稳定 ID 成为唯一登录主体；四种角色可兼任，角色/停用/令牌版本每次由服务端核查。创建端和管理端使用同一 Bearer，旧 adminId-only JWT 失效。
2. 去掉登录、改密、重置密码、启动时按同名 Admin/User 关联与密码同步的行为。新安装只在完全空库初始化管理员，已有成员不被启动配置重新激活或改密。
3. 单次邀请：随机秘密只返回一次，数据库只保存摘要；角色与有效期来自服务端，支持撤销/过期/并发单次领取。邀请人失去管理员身份时旧邀请永久撤销，恢复角色也不复活。
4. 成员版本冲突、停用撤销会话、最后有效管理员保护。遗留创建/激活接口退出，额度设置保留，密码重置仅处理指定统一账号。硬删除继续禁止。
5. 明确项目/方案/资产/个人 Skill 交接：选择真实来源、接收者、类型和 ID；一笔事务处理全部选择，保留创建者、可见性、历史版本和审计。拒绝导致接收者或未选子资源所有者失去私有父级访问的交接，不自动共享/转移额外内容。
6. 管理员可通过统一账号访问已有私有项目、方案、素材和个人 Skill。素材在 multipart/文件存储之后、写入前再次校验身份和会话；撤权过程中上传不能继续提交版本，已暂存文件按租约补偿。
7. 个人 Skill：八字段声明式规则、所有权过滤、不可变版本、修订号冲突、归档/恢复、指定版本导出和独立导入副本。来源与摘要只是追溯信息，不是读取原作者数据的凭证。不执行上传脚本。
8. 手工长期偏好：仅本人管理，必须明确确认后保存；编辑文字撤销此前确认。不声称已经实现 AI 偏好建议或规划自动应用。
9. 新成员/邀请/交接页面、我的 Skill 页面接入真实 API；新管理内容从旧暗色 CSS 作用范围移出，修复白底白字，未追加全局 !important。
10. Windows 后台启动器改为由 Node 自己保存 stdout/stderr；不再依赖启动 PowerShell 的重定向读取器。保留日志并对已知本地秘密做跨分块脱敏。

## 修改范围与原因

| 范围 | 关键文件 | 原因 |
|---|---|---|
| 统一身份 | backend/src/identity/*；middleware/auth.ts；routes/auth.ts、userAuth.ts、identity.ts、admin.ts；utils/seed.ts | 消除同名提权、停用和双会话不一致，提供邀请、保护和审计 |
| 数据迁移 | backend/prisma/schema.prisma；20260906110000_unified_identity；20260906120000_personal_skills | 只增量添加身份、邀请、审计、技能和偏好结构 |
| 权限集成 | backend/src/assets/*；routes/assets.ts、productProjects.ts、creationSchemes.ts | 管理员能力来自当前角色，素材提交前复查撤权，交接不破坏私有范围 |
| 技能服务 | backend/src/skills/*；routes/skills.ts；app.ts | 私有声明式规则、版本、独立副本和显式偏好 |
| 页面 | frontend/src/features/identity/*、features/skills/*；MemberAdminPage.tsx；SkillsPage.tsx；JoinPage.tsx | 用真实表单和请求替换旧账号入口，提供技能与交接流程 |
| 会话/布局 | frontend/src/store/index.ts、api/index.ts、App.tsx；layout 与 studio-shell 的相关文件 | 当前角色决定导航、晚到请求不串号、避免旧 CSS 污染 |
| 本机启动 | scripts/local-dev.ps1、local-dev-service.cjs、local-dev-logging.cjs | PowerShell 退出后仍持续保存真实终端输出 |
| 回归测试 | backend/tests/identity*、skills*、run-identity-boundaries.cjs；frontend/tests/identity-*、skills-*、account-profile、admin-identity-integration；scripts/testing/local-dev-logging.test.cjs | 对照真实缺口验证权限、迁移、版本、UI 和日志安全 |

详细接口与文件清单另见 identity-design.md、identity-ui-notes.md、identity-handoff-ui.md、skills-backend.md、skills-ui-notes.md。

## 数据与安全

- 活跃库仍是 D:\Projects\ai-drawing-platform\.local\data\refactor-20260906.db，现有 **32 个迁移**。没有再切空库掩盖历史，也没有 reset。
- 两次增量升级前均通过 SQLite 一致性快照备份，位于 .local/backups/identity-* 与 skills-*；备份目录限制为当前用户/SYSTEM。
- 本地身份映射仅依据新 profile 创建记录中同一新建事务的精确 ID 和来源摘要，不依据用户名。无法明确匹配的旧库不自动合并。
- 两个升级证明分别是 .local/refactor-verification/identity-upgrade-proof.json、skills-upgrade-proof.json。Skills 升级前后，已有账户、素材、生成历史及审计表内容指纹全部相同。
- 老库 .local/data/windows-dev-20260906.db 与原配置保留，没有访问或复制生产内容。
- 当前 1 个本地成员、1 份合成输入素材及 2 个不可变文件版本；浏览器又建立 1 份明确标注“未调用模型”的验收技能及 2 个规则版本。生成图片/视频均为 0；提供商启用/配置 Key 数均为 0。
- 本地账号仍为 localadmin；密码只在当前 backend/.env 私下查看。本次没有重置密码，没有在聊天/日志回显秘密。
- 依赖没有新增或大版本升级。此次重新 npm audit，前后端均 0 项。此前 nanoid/PostCSS 等兼容修复保留；esbuild 0.25.12、Prisma/client/engines 5.22.0 的逐包审查继续保留，安装脚本默认禁用。手动 Prisma generate 仅针对已审查版本。

## 实际验证

| 项目 | 结果/证据 |
|---|---|
| 后端全量隔离 | 352 通过，12 默认跳过；.local/test-runs/2026-09-06T12-34-31-976Z-31204 |
| Foundation 独立真库套件 | 78 通过，包含上面 12 个默认跳过项；.local/test-runs/2026-09-06T12-34-31-976Z-31204 |
| 前端全量隔离 | 221 通过；.local/test-runs/2026-09-06T12-34-31-976Z-31204 |
| 工具/环境隔离 | 46 通过；.local/test-runs/2026-09-06T12-34-31-976Z-31204 |
| 生产构建 | 前后端通过；.local/refactor-verification/build-identity-skills.log |
| 类型检查 | 前端源码与全部测试一起严格检查通过；后端生产类型检查通过 |
| Windows 进程保护 | local-dev-state.test.ps1 通过，没有真实启动/停止其他进程 |
| 在线本地检查 | 统一登录、成员/邀请/审计/技能/偏好/素材响应 200，匿名相同资源 401；SQLite integrity=ok，外键错误0；live-identity-skills-proof.json |
| 文件保留 | 原素材 v1/v2 再次授权下载，原始字节校验相同 |
| 隐私排除 | Git 候选与日志扫描未发现真实环境/数据库/node_modules 被纳入，也未发现新旧本地秘密泄漏；privacy-checkpoint.json |

Foundation 与后端测试存在重叠，不能相加当作独立测试总量。边界包装测试内部还运行了 11 项真实 HTTP/存储/撤权/交接检查，不冒充 30 用户全流程模拟。

## 浏览器真实证据

- 成员页实际登录、读取统一角色和真实列表；编辑弹窗及创建邀请弹窗打开，Escape 回到触发按钮。
- 独立浅色页面排除了 admin-shell 与 ai-app-shell；实际标题颜色 rgb(23,32,51)，不再白底白字。
- 桌面 1829×1157；笔记本 CSS 1367×900；手机 CSS 390×844，文档 scrollWidth=390。手机邀请弹窗底部约752，在844高度内；临时视口覆盖已恢复。
- 交接页面真实选择 localadmin 后加载实际素材候选，未在活跃库执行交接或修改成员权限。
- 通过浏览器实际新建验收技能、保存 v2、再预览 v1；v1 说明未被改写。未调用任何模型。导出 v1 另通过本地 API 校验；导入/导出/偏好/邀请领取的更多成功与异常路径由隔离接口及组件测试覆盖。
- 技能手机长弹窗另实测 CSS390×844、scrollWidth390、弹窗底部约828、保存按钮底部约811；但该次截图捕获超时，未把几何检查记作完整视觉验收，未保存的表单已关闭并恢复视口。
- 截图保存在 .local/refactor-verification/identity-ui/ 和 skills-ui/。
- 不把上述范围称为完整业务端到端验收。Chrome 文件选择器上传仍是此前未完成项，本轮未代改扩展权限。

## 访问与停止

- 前端：http://127.0.0.1:5173
- 成员/邀请/交接：http://127.0.0.1:5173/admin-embedded?tab=members
- 我的 Skill：http://127.0.0.1:5173/skills
- 素材库：http://127.0.0.1:5173/asset-library
- 后端健康：http://127.0.0.1:3001/api/health
- 在项目根运行 npm.cmd run dev:status / npm.cmd run dev:stop / npm.cmd run dev。
- 终端输出保留在 .local/logs/；后端应用日志仍在当前 profile。服务只绑定127.0.0.1，未改防火墙。

## 仍未完整实现

- 项目成员协作/负责人授权范围、五阶段服务端权威推进、输入修订作废旧方向/试样。
- 个人 Skill 和素材引用真正进入规划快照、冲突提示、真实试样与产品基准图区分、模型能力对应参数/尺寸。
- 持久图片子任务、跨进程三层并发、幂等/恢复/部分成功/仅存储重试、新轮次重做。
- 精修版本谱系、候选/待确认/已确认审核及成品导出。
- 自动提炼但待确认的偏好建议；Lsky 实际版本/API 文档及安全适配。
- 完整30用户模拟、浏览器全工作流、Docker构建/运行/更新恢复演练、版本/标签发布工作流。

缺模型 Key 不妨碍继续开发这些模块，但没有 Key 时不能完成真实上游出图验证。需要用户私下配置规划/多模态模型及绘图提供商 Key、模型与地址；Lsky 仍需非秘密的部署版本/API文档。没有连接生产、操作 Docker/sub2api/卷/WSL、推送、提交或发布。
