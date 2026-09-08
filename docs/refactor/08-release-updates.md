# 发布与受限更新链路交付记录

> 历史阶段记录：下文描述当时的实现与验证，不是当前环境或发布状态。当前功能见[功能状态](../features.md)，正式发布见[v1.0.0 记录](11-first-release.md)；凭据、账号、目录与测试数字不能跨阶段套用。


> 后续更新：用户启动Docker后，真实本地Linux容器验收已完成，见 [09-docker-container-acceptance.md](09-docker-container-acceptance.md)。下面保留本阶段当时的历史状态；目标服务器和远程发布仍未执行。

日期：2026-09-07。执行目录：D:/Projects/ai-drawing-platform。

## 结论与边界

本轮已落地 GitHub 验证/发布配置、独立更新器、管理员版本页、首次安装工具和安全回滚机制，并完成下面列出的本地验证。**尚未发布到 GitHub/GHCR，尚未连接或部署服务器；真实 Linux Docker 安装→升级→回滚验收没有完成。**

Windows Docker CLI/Compose 可用，但 dockerDesktopLinuxEngine 管道当前不存在。已记录连接失败，不以此推断 Ubuntu WSL 问题，也没有启动/重启 Docker、修 WSL 或操作其他容器。现有 sub2api 未被停止、修改或删除。

现有分支 codex/persistent-image-jobs、HEAD 9ee70c38785290d6a1294d2f45ecfd0f73e0eccc 保留；没有自动 Git 提交、推送、标签或远程发布。接手时已有的大量未提交改动均保留。

## 本轮修改及原因

| 文件/目录 | 用途 |
| --- | --- |
| .github/workflows/checks.yml、release.yml | 日常只验证；稳定标签先验证同一源代码，再发布 app/updater 固定摘要及 Release 清单 |
| scripts/release/、release/compatibility.json | 元数据、迁移指纹、稳定版本清单、数据兼容代次、发布前失败即停止的检查 |
| Dockerfile | 在既有 Node22 容器/依赖脚本政策上增加版本元数据和只读迁移预演工具；未替换 Windows Node |
| .gitattributes | 未来检出的行尾约束，以及一个不可改写的历史 CRLF 字节例外 |
| backend/src/updates/、backend/src/routes/updates.ts | 当前角色鉴权、固定更新器代理、内部机器认证状态、持久存储安全检查、白名单阶段日志 |
| backend/src/app.ts、server.ts、services/maintenance.ts | 维护中保留受认证的更新控制/只读状态；共享维护锁、暂停恢复与任务领取 |
| frontend/src/features/updates/、pages/AdminDashboard.tsx、components/studio-shell/StudioShell.tsx | 版本页和侧栏入口、明确确认、兼容回滚、断线只读重连、不重放升级请求 |
| deploy/updater/ | 受限 Docker 控制、发布源校验、原子状态/维护归属、排空/健康流程；web app 不挂载 Docker socket |
| deploy/setup.cjs、deploy/compose.release.yaml | 只对不存在的独立目录准备首次部署；私下生成秘密、固定持久数据目录和本机端口 |
| docker/ops/ | SQLite一致性新快照、WAL逻辑大小/容量限制、在无网络副本上预演迁移 |
| .gitignore、.dockerignore | 阻止部署环境/secret目录/运行态进入 Git 或镜像上下文 |
| scripts/testing/、backend/tests/updates*.test.ts、frontend/tests/updates-panel.test.tsx | 发布、权限、恢复、迁移、接口、界面回归；已审查运行时新增内容后更新冻结摘要断言 |
| docs/plans/docker-release-updates.md、docs/release/docker-updates.md | 已批准方案、接口、安装操作、故障恢复与限制 |

没有修改依赖版本或锁文件，也没有全局开放生命周期脚本。Docker/CI 继续 npm ci --ignore-scripts，执行原先逐包审查的明确准备步骤；不使用 npm audit fix --force。本轮没有重新做完整漏洞审计，不能据本轮测试宣称所有依赖无漏洞。

## 实现的操作保护

- 浏览器只能提交已检查的版本号；不能提交镜像URL、Docker命令、路径或机器令牌。
- 当前数据库管理员权限在解析请求后再次确认；内部状态需要独立机器凭证。
- 检查正式发布不等于升级；响应丢失只查询状态，绝不自动重发升级或模型请求。
- 先拉取并比对镜像，然后持久维护/排空，保留从未开始的排队任务；活动/不确定模型结果会阻止替换。
- 使用SQLite备份API而非直接复制活跃WAL数据库；基于固定读快照的逻辑大小做容量检查，备份不覆盖旧目录。
- 历史迁移缺口、失败、回滚标记、改写校验和均阻止迁移预演；实际迁移前已在新的隔离副本上验证。
- 只替换当前Compose项目app，不更新sub2api、不操作其他项目/数据卷、不自动更新更新器本身。
- 回滚必须匹配迁移指纹和dataEpoch；仅切换镜像，不用旧数据库覆盖新业务数据。跨结构/语义恢复须独立审核。
- 维护锁原归属和待交接归属都持久记录；进程崩溃、锁文件重命名后磁盘报错、再次重试均不丢失锁归属或回滚目标。
- 失败的镜像拉取不覆盖上一版本；恢复到相同镜像不会抹掉原来可用的上一版本。
- 首次安装root准备所有者；app UID1000，更新器UID0/GID1000读取0440令牌，未给令牌全员读取权限或增加Linux能力。
- 发布前只有被正面确认的404可视为不存在；网络/权限/限流/服务错误必须阻止发布，不能据此覆盖已有版本标签。

独立更新器仍是受信任的高权限组件；Docker socket并不提供真正的项目级权限隔离。固定白名单缩小接口可执行的范围，不消除宿主机层面的高权限风险。

## 已执行验证

本地 Node v24.18.0；所有测试用独立临时数据库/环境，测试网络守卫阻止连接模型和非测试服务。

| 验证 | 实际结果 |
| --- | --- |
| 最终完整后端套件 | 887通过，12项默认跳过 |
| 最终完整前端套件 | 641通过 |
| Foundation套件 | 81通过，覆盖默认跳过场景；与后端部分重叠，不能简单相加为独立测试总数 |
| 发布修正后的完整tooling套件 | 334通过，1项POSIX专属检查在Windows跳过 |
| 后端源代码及新增测试严格TypeScript检查 | 通过 |
| 前端源代码及全部测试严格TypeScript检查 | 通过 |
| 前后端生产构建 | 通过 |
| 真实SQLite/Prisma副本迁移 | 使用新库与新快照，额外添加仅存在于临时目录的候选迁移；预演通过，源库和备份哈希保持不变；旧结构回滚被拒绝 |
| Compose最终渲染 | 通过；摘要覆盖文件生效、app仅127.0.0.1发布、updater无宿主端口、web app无Docker socket |
| 本地浏览器 | 实际打开并点击读取状态；显示本地开发/未配置更新器，升级和回滚禁用；侧栏入口已补齐 |
| 本地HTTP | 前端200、后端健康200；匿名管理员更新接口401、无机器凭证内部状态401 |

证据（本机Git忽略目录）：
- .local/test-runs/2026-09-07T14-56-36-063Z-14664/：最终完整后端、前端、foundation和当时tooling结果。
- .local/test-runs/2026-09-07T15-14-52-223Z-45840/：发布失败保护补齐后的完整tooling结果。
- .local/release-verification/build-final.log
- .local/release-verification/tsconfig-updates-tests.json
- .local/release-verification/compose-rendered.json
- .local/release-verification/local-health.json
- .local/release-verification/updates-local.png
- .local/release-verification/docker-availability.log
- .local/refactor-verification/sub2api-binding/privacy-check.json：扫描已知本地秘密，不输出秘密值。

## 本地服务与数据

- 前端：http://127.0.0.1:5173
- 版本页：http://127.0.0.1:5173/admin-embedded?tab=updates
- 后端健康：http://127.0.0.1:3001/api/health
- 现有本地数据库：D:/Projects/ai-drawing-platform/.local/data/samples-2026-09-06T22-12-54-398Z.db
- 开发日志：D:/Projects/ai-drawing-platform/.local/logs/
- 查看/停止：在项目目录执行 npm.cmd run dev:status / npm.cmd run dev:stop。

未对现有本地库执行reset、覆盖或恢复。此前已配置的sub2api秘密没有复制到发布文件，本轮真实模型调用次数为0。首次新服务器的模型配置需在服务器后台私下设置，不从旧生产或本地环境自动复制秘密。

## 尚待执行，不冒充通过

1. Docker Linux引擎可用后，用全新专用目录/容器完成真实安装、启动、维护、升级、故障恢复、回滚验收；不借用现有sub2api数据或卷。
2. 当前发布目标为linux/amd64；ARM64必须另行构建验证。
3. 用户确认发布源代码与首个稳定版本并执行提交/推送；GitHub Actions实际运行、GHCR权限和Release资产验收。
4. 用户提供服务器系统/架构、独立路径、端口、域名/HTTPS入口；注册表/GitHub读取凭证在服务器私下配置，不发聊天。
5. 真实生产旧库若需接管，单独确认数据用途、存储路径、历史校验和、完整灾备和回滚代次；不运行首次安装覆盖旧库。

本轮交付是发布更新机制，不意味着精修/全套生成/审核导出等既有未完业务都已完成，也不等于全产品生产就绪。后续功能差距继续按前序refactor交付记录处理。
