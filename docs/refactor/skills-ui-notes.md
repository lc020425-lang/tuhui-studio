# 个人技能库与显式偏好编辑器交接

日期：2026-09-06。范围：已批准规格第 10 节的独立前端；主线程负责认证路由、导航及规划消费者。

## 已核对的契约

只读参照 `backend/src/skills/{types,validation,service}.ts`、`backend/src/routes/skills.ts` 和 Prisma 模型；不修改后端、共享前端、环境配置或生产数据。

- 列表：`GET /skills?page=1&pageSize=20&archived=exclude|only|include`；响应 `{items,page,pageSize,hasMore}`。权限完全由服务器限定，不先拉取其他用户再客户端过滤。
- 详情：`GET /skills/:id`，含 `currentVersion`；列表记录本身没有当前版本。
- 新建 `POST /skills`；编辑 `PATCH /skills/:id`，内容加 `revision`。编辑创建不可变新版本，revision 不是版本号。
- 归档 `DELETE /skills/:id`，恢复 `POST /skills/:id/restore`；请求体均为 `{revision}`。
- 版本列表、详情：`GET /skills/:id/versions`、`GET /skills/:id/versions/:versionId`。
- 导出：`GET /skills/:id/export?versionId=…`；包固定为 `{format:'personal-skill',schemaVersion:1,source:{skillId,versionId,versionNumber},skill:{name,description,document},digest}`。
- 导入：`POST /skills/imports`，原包直接作为请求体；后端校验规范 JSON 的 SHA-256 摘要并创建独立副本。来源是自述追溯信息，不是身份认证、共享权限或实时链接。
- 偏好：`GET/POST /skills/preferences`、`GET/PATCH/DELETE /skills/preferences/:id`。新建 `{name,rule,confirmed:true}`，编辑另加 `revision`；删除只有 `{revision}`。管理员也只读写本人偏好。
- 边界：名称 1–120 字符，说明 0–1000；八个规则字段均为 1–16 条，每条 1–512 字符；文档 JSON UTF-8 不超过 48 KiB、请求体不超过 64 KiB。偏好规则 1–2000 字符；只接受声明式文本。后端为最终校验权威。

## 实施顺序

1. 先写真实 Axios 边界请求模拟测试并运行，记录预期失败。
2. 在技能特性目录内定义 DTO、请求包装、边界校验、当前会话作用域；所有请求使用共享 `api` 和 AbortSignal。
3. 使用已有 studio-ui/Radix 组件实现中文分页库、八字段编辑、版本只读预览、精确版本导出、独立导入、归档恢复。
4. 实现纯手工长期偏好；显式勾选确认后才能保存，编辑后撤销旧确认；可读、可改、可删除。
5. 运行精确文件离线测试及类型检查，填写真实证据和主线程接入要求。无提交或推送。

## 实施核验

- [x] 请求意图和边界测试先红后绿。
- [x] 会话切换取消请求、清空草稿及阻止旧导出下载。
- [x] 冲突不会自动覆盖或重试写入。
- [x] 弹窗 Escape、焦点、空态、错误和旧数据只读状态。
- [x] 最终测试、文件清单和接入说明。


## 已交付文件

| 文件 | 职责 |
| --- | --- |
| `frontend/src/pages/SkillsPage.tsx` | 命名导出 `SkillsPage`；认证缺失提示和数字会话 epoch 重挂载，不要求生成权限 |
| `frontend/src/features/skills/SkillsLibrary.tsx` | 技能库与长期偏好分区；服务器状态筛选、真实分页、新建及导入入口 |
| `frontend/src/features/skills/SkillEditor.tsx` | 八个逐行字段；完整内容更新创建新版本；CAS 冲突后明确放弃草稿重读 |
| `frontend/src/features/skills/SkillDetails.tsx` | 只读详情、归档/恢复确认、版本分页与按版本标识读取/导出 |
| `frontend/src/features/skills/ImportSkillDialog.tsx` | 粘贴 JSON，保持包原值提交，后端校验成功才报告独立副本已创建 |
| `frontend/src/features/skills/PreferencesLibrary.tsx` | 仅本人偏好分页、完整规则阅读、编辑及删除入口 |
| `frontend/src/features/skills/PreferenceDialog.tsx` | 手工编辑和显式确认；修改文本即取消旧确认；读取最新 revision；确认删除 |
| `frontend/src/features/skills/api.ts` | 共享 Axios `api` 的相对路径请求；所有请求带 AbortSignal；DELETE 带 JSON 请求体 |
| `frontend/src/features/skills/types.ts` | 精确镜像线上的摘要、详情、快照、包、分页和偏好 DTO |
| `frontend/src/features/skills/validation.ts` | 首版字段、字符/字节边界和声明式标记检查；中文错误映射；摘要由后端最终校验 |
| `frontend/src/features/skills/session.ts` | 当前账号、令牌、角色与单调 epoch；同步订阅使 A→B→A 批量切换也失效；无持久缓存 |
| `frontend/src/features/skills/requests.ts` | 请求生命周期、取消、迟到结果屏蔽、单次提交锁和只读旧数据状态 |
| `frontend/src/features/skills/download.ts` | 精确核对返回包的技能/版本标识及版本号；Blob 下载、移除锚点与释放对象网址 |
| `frontend/src/features/skills/presentation.tsx` | 只读所有者和声明来源、八项安全文本预览、分页、中文错误摘要与焦点 |
| `frontend/src/features/skills/skills.module.css` | 局部样式和窄屏布局；无全局选择器或 `!important`；不修改旧壳 |
| `frontend/src/features/skills/index.ts` | 功能组件及 DTO 类型出口 |
| `frontend/tests/skills-library.test.tsx` | 34 项真实页面/真实 Axios 包装测试，仅替换传输层 |
| `frontend/tests/skills-validation.test.tsx` | 28 项格式、声明标记、UTF-16 字符与 UTF-8 字节边界测试 |
| `docs/refactor/skills-ui-notes.md` | 本交接文档 |

## 安全与交互行为

- 普通成员、管理员都只调用相同的授权列表路由，不发送 ownerId/角色查询、不拉全量后过滤。偏好列表独立请求，未打开分区时不预载偏好。
- 所有者、创建者及三个来源字段只读。没有转移、共享链接或读取声明来源技能的入口。后台返回的数据只按 React 文本呈现；没有 HTML 注入、模板求值或脚本运行。
- 新建、导入和偏好写入不夹带所有者/元数据。导入直接提交解析出的原包，不重新计算摘要、不改名或覆盖原技能；后端校验摘要，不把有效摘要当作作者身份认证。
- **内容版本号与 revision 分开**：显示和导出使用快照 `number`/`id`；CAS 使用技能/偏好 `revision`。归档/恢复不会在客户端假造内容版本。
- 冲突不自动重试、重放或覆盖。保留草稿并禁用保存，必须明确“重新读取并放弃草稿”再操作；偏好重读后取消确认。未修改的导入字段保留原数组条目边界，包括单条规则内部的换行。
- 所有写入都由按钮/表单动作发起。偏好未勾选不能保存，直接触发表单提交也会阻止；修改文本必须再次勾选。没有 AI 偏好建议、隐式学习或自动保存。
- 请求作用域检查当前用户、令牌、角色及会话 epoch，切换立即取消请求并清除旧弹窗、草稿、粘贴包和成功提示。即便传输迟到，也不能发布旧结果或生成下载。权限撤销也触发清空。
- 同页刷新失败可以保留明确标注的上次读取内容，但相关操作禁用；401/403/404 丢弃该次读取缓存。分页变化不显示前一页的记录。
- 弹窗复用已有 Radix Dialog：Escape 可关闭，外部触发器用于恢复焦点；长表单错误自动聚焦错误摘要。未完成请求关闭后会取消，但不会谎称撤销了服务器可能已接收的写入。
- 移动端不隐藏编辑控件；清晰建议复杂编辑使用电脑。滚动正文/固定可见页脚由现有 Dialog 布局提供，无针对旧暗色壳的样式补丁。

## 验证结果（本代理实测）

最终一轮（2026-09-06，约 20:09，Asia/Shanghai）：

```text
node scripts/test-local.cjs frontend tests/skills-library.test.tsx tests/skills-validation.test.tsx
2 test files passed; 62 tests passed (34 + 28); 0 failed.
Evidence: .local/test-runs/2026-09-06T12-08-58-603Z-42396

node frontend/node_modules/typescript/bin/tsc --noEmit --project frontend/tsconfig.json
Exit 0.

node frontend/node_modules/typescript/bin/tsc --noEmit --project .local/refactor-verification/tsconfig-tests.json
Exit 0. This main-provided config includes ALL frontend src + tests.
```

定向严格检查还使用同一前端配置、现有 Vite 类型声明、测试 setup、全部 Skills 源码和两份测试作为根文件，连同导入依赖做 TypeScript `noEmit` 检查：19 个根文件，0 诊断。不通过删减测试类型来掩盖问题。

TDD 证据：

- 首批页面测试先运行，因尚无 `SkillsPage` 失败：`.local/test-runs/2026-09-06T11-47-21-690Z-41872`。
- 校验测试先运行，因尚无 validation 模块失败：`.local/test-runs/2026-09-06T11-49-05-083Z-36572`。
- 补充长表单错误焦点测试先失败，再增加可聚焦的错误摘要并通过：红态 `.local/test-runs/2026-09-06T12-05-16-851Z-42872`；绿态及其他新增边界见最终证据。
- 测试过程修正了测试本身的规范角色、无效 Testing Library 参数、错误提示选择器和连续异步提交时未等待上一步失败的问题。未用生产分支或虚假 UI 绕过失败。

测试使用真实组件、真实共享认证拦截器和功能 API，只在 Axios 传输适配器返回确定的模拟响应；覆盖请求方法/路径/查询/请求体、当前认证令牌、取消、CAS、原包导入、精确版本下载和对象网址清理。**没有访问真实模型、外部服务或活动数据库，也没有读取任何 `.env`。**

这 62 项是隔离的行为和边界测试，不是生产后端或真实浏览器视觉验收。真实本地浏览器、移动端溢出与长弹窗页脚实测由主线程进行；本代理不重复或冒领该验证。

## 主线程集成与边界

主线程已告知完成下列接入（本代理未修改相关文件）：

1. `/skills` 使用 `UserRoute`，无需生成能力 flag；导航“我的 Skill”。
2. 页面属于现代 surface，位于旧 `ai-app-shell` 暗色全局样式范围之外。请继续保持这个边界；`StudioUiScope` 本身不是对抗旧全局覆盖的补丁。
3. `/api/skills` 挂在通用 JSON parser 之前，保留 Skills 自身 64 KiB parser 与认证。
4. Skills 数据库迁移与统一所有权交接由主线程完成/管理，不由此功能修改。

待后续工作而非本次前端缺陷：

- 规划/创作消费者尚未由此功能接入。页面没有“应用到创作框”假按钮；规则优先级、冲突提示和版本规划快照由后续真实消费者实现。
- 没有 AI 推断偏好、脚本上传、文件选择器或自动同步。首版导入明确采用粘贴 JSON。
- 所有权转移不属于本页，仍由统一成员管理流程处理；后台没有单独 Skills 转移路由，不应另造。
- 前端校验是后端首版契约的镜像；后端如改字段、边界或错误契约，应同步更新该特性与边界测试。服务器始终为授权、摘要及内容校验的最终权威。

未执行提交、推送、生产/sub2api 操作或共享文件编辑。
