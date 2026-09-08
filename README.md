# AI 产品图创作平台 — 本地重构中

## v1.0.0 Docker 命令部署

**v1.0.0 已正式发布（2026-09-08）**，对应源码 `90955da`。应用镜像、独立更新器镜像、发布清单和部署包已由 GitHub 流水线构建并完成校验。**服务器安装和健康验收尚未完成，发布不等于服务器安装成功。** 开发分支仍为 `codex/command-deployment`，没有合并到 `main`，没有主动更改仓库或镜像可见性。

### 已发布版本的源码入口

```bash
git clone --branch v1.0.0 --single-branch https://github.com/lc020425-lang/ai-drawing-platform.git
cd ai-drawing-platform
bash deploy.sh --help
# 在已确认的 Linux 目标上检查已有 Docker/Compose/Bash；不安装系统软件
sudo bash deploy.sh doctor
```

服务器运行部署命令只需 Linux/amd64 的 **Bash、已有的 rootful 本机 Docker 和 Compose**，不需要宿主机 Node/npm。Git clone 可在工作机完成后复制入口和 `deploy/` 到服务器。私有仓库使用本机安全 Git 认证，不把令牌放进 URL。已有 root 会话可省略示例中的 `sudo`。

### v1.0.0 正式部署包（推荐）

从 [v1.0.0 正式发布页](https://github.com/lc020425-lang/ai-drawing-platform/releases/tag/v1.0.0) 取得 `ai-drawing-platform-deploy.tar.gz`、`release-manifest.json`、`SHA256SUMS`，三者必须来自同一次发布。私有仓库需先用有权限的 GitHub 账号登录。放进全新项目专属暂存目录，可先在工作机校验/解包再复制到服务器：

```bash
sha256sum --check SHA256SUMS &&
  tar -xzf ai-drawing-platform-deploy.tar.gz
bash deploy.sh --help
sudo bash deploy.sh doctor

# 先按部署指南私下准备只读 GitHub/GHCR 凭证，确认系统与端口后再安装
# /opt/ai-drawing-platform 需预先建立，app 目录必须不存在
sudo bash deploy.sh install --dir /opt/ai-drawing-platform/app --port 3001 \
  --repo lc020425-lang/ai-drawing-platform --manifest "$PWD/release-manifest.json" \
  --registry-config "$HOME/.config/ai-drawing-platform/registry" \
  --github-token-file "$HOME/.config/ai-drawing-platform/github-token"
```

上面按私有访问准备，**不是镜像公开的声明**。私有镜像需先用 `docker --config "$HOME/.config/ai-drawing-platform/registry" login ghcr.io` 在专用目录登录，再给 `install` 显式传 `--registry-config DIR`；私有 Release 的安装及后续更新还需 `--github-token-file FILE`。秘密只能由你在本机私下写入 `0600` 文件，**不要发送到聊天、命令参数或 Git**，不读取全局 Docker 凭证。

默认入口 **`127.0.0.1:3001`**，目录 `/opt/ai-drawing-platform/app`。`--url ORIGIN` 仅指定已配置反向代理的访问 origin，不开启公网端口。安装依次选择 `--manifest FILE`、bundle 同目录清单、`--repo OWNER/REPO` 的稳定 Release；Release 不存在或无法验证时应明确失败，不创建应用数据库或声称安装成功。已有目录一律拒绝覆盖。

以下命令仅用于完成首次正式安装后的项目目录；`update` 和 `rollback` 会先显示目标版本并要求确认：

```bash
cd /opt/ai-drawing-platform/app
sudo bash deploy.sh status
sudo bash deploy.sh check
sudo bash deploy.sh update
sudo bash deploy.sh logs
sudo bash deploy.sh rollback
```

更新/回滚先显示确切版本并确认，已获批的非交互操作可加 `--yes`；不会重装数据库或自动升级更新器自身。完整可复制命令、私有认证及所有参数见 **[命令式部署指南](docs/release/command-deployment.md)**。原有[低层部署/更新说明](docs/release/docker-updates.md)与下文历史参考继续保留。

首发状态与固定摘要见 [v1.0.0 发布记录](docs/refactor/11-first-release.md)；命令部署与 Linux 并发修复的验证记录见 [统一部署命令交付记录](docs/refactor/10-command-deployment.md)。下文保留各阶段记录，其中早期数据库路径、未完成项和「未做 Docker 验收」等描述不是当前发布状态；当前服务路径以 `npm.cmd run dev:status` 为准。

## 早期重构记录（历史状态）

**不是完整重构完成或生产发布声明。** 当前落地了可重复的本地验证基础、新壳层与部分 UI 基础、图片隐私/保留保护，以及正式素材的上传、版本、权限和管理。此次继续实现了统一身份、邀请/停用/明确交接、个人 Skill 与手工偏好。正式需求/素材/Skill与文字策划、方向选择已接通；图片试样、整套持久任务、审核导出等仍未完成。

该阶段交付与验证：`docs/refactor/02-authoritative-planning-delivery.md`。身份与技能记录见01文档。成员/邀请/交接入口 `/admin-embedded?tab=members`，个人技能入口 `/skills`。

## GitHub 检查点与部署

本次已获得源代码推送授权，按开发分支交付；部署目标需单独确认。参见 `docs/release/preview-checkpoint.md`。历史进度文档中的“未推送/禁止提交”记录的是当时状态，本检查点不等于生产发布。

## 先读

- 完整规格：`docs/specs/product-visual-refactor-handoff.md`
- 实施计划：`docs/plans/product-visual-refactor.md`
- 实际版本与差距：`docs/refactor/00-local-gap-audit.md`
- 进度/未完成项：`docs/refactor/progress.md`
- 本地验证入口：`docs/refactor/local-verification.md`

## 早期本机环境（当前路径以 dev:status 为准）

项目根目录：`D:\Projects\ai-drawing-platform`。

```powershell
npm.cmd run dev:status
npm.cmd run dev:stop
npm.cmd run dev
npm.cmd test
npm.cmd run build
```

- Vite：`http://127.0.0.1:5173`
- 后端健康：`http://127.0.0.1:3001/api/health`
- 当前库：`.local/data/refactor-20260906.db`（新建独立重构库，33 个迁移）。
- 当前上传/视频/应用日志：`.local/profiles/refactor-20260906/`。
- 原开发库 `.local/data/windows-dev-20260906.db` 原地保留；原配置备份位于新 profile 的 `previous-profile/`，没有 reset/覆盖或猜测历史图片归属。
- 账号 `localadmin`；密码只在当前 `backend/.env` 的 `ADMIN_PASSWORD`，请在本机编辑器私下查看。切换新库时生成了新的本地秘密，不要把旧密码当作新密码。
- 全部秘密、数据库、上传、日志与测试产物被 Git/Docker 上下文排除；源代码推送不包含本地秘密与数据，生产环境未操作。

**已有环境不要重跑初始化。** 新 clone 的安全配置入口是 `node scripts/init-local.cjs`，需在任何 `.local` 工作目录建立前执行；它只生成配置，不创建/迁移数据库，遇到已有配置/数据直接拒绝。依赖分别在 backend/frontend 以 `npm.cmd ci --ignore-scripts` 安装，必要脚本按已审查版本单独处理，不全局放开。

## 正式素材范围

`/asset-library` 使用新的 `/api/assets`，不是把旧图库当成已完成资产迁移。私有默认、服务端权限过滤、受保护 Blob 预览、原始文件版本、元数据编辑、搜索、上传新版本和引用保护已接入。旧生成图片仍走独立历史图库。

创作页已接入结构化引用和当前授权检查；新图床适配及完整引用释放流程仍未完成。旧实验创作页已替换为服务端权威工作区。当前只到文字方向/试样准备边界，不应将其视为已完成整套生图。

## 本轮浏览器验收边界

真实浏览器已验证新导航/弹窗、素材列表、认证 Blob 预览、元数据改名、刷新后保留、v1/v2 历史选择与手机抽屉边界。新库中的示例是清楚标注的本地合成测试输入，不是 AI 出图。

此前 Chrome 扩展文件选择受权限限制；本轮已通过内置浏览器完成真实 filechooser → 上传 → 引用 → 保存 → 授权预览，并核对原文件字节。没有修改 Chrome 扩展权限，不能称为该权限问题已修复。此前部分素材截图和本次技能手机长表单截图捕获超时，未将缺失截图记为通过；本次成员页、手机邀请弹窗与技能历史版本截图已实际保存。

没有调用真实付费模型，没有进行 30 用户全工作流压测，没有完成 Docker 运行/更新演练，也没有生产发布。

## 素材目录保护

素材目录在首次文件 I/O 前按有效配置固定到数据库；之后直接改动上传目录不会静默把旧版本指向另一位置，而是拒绝不兼容变更。迁移根目录需单独维护流程，详见 `backend/src/assets/STORAGE.md`。

## 本次新增身份与技能边界

登录只使用统一 User 身份，不再按同名关联旧 Admin。旧库必须明确映射；启动不会重新同步已有密码。个人 Skill 已有真实版本/导出导入/归档与交接，并通过明确选择的版本进入文字策划快照；不会自动应用或修改长期偏好。成员页和技能页独立于旧暗色全局样式。Windows 终端日志现在由 Node 启动器直接持有并脱敏，不依赖启动 PowerShell 存活。

## 正式创作入口

`/create` 可建立私有SKU、选择平台和方案、保存需求/产品事实、选择正式素材版本与个人Skill。没有支持看图的规划模型时可以先保存，不能请求文字策划。规划与采用方向受服务端修订/权限控制；历史结果和输入快照保留。持久图片任务尚未接入，不显示假试样或整套结果。

## GitHub / Docker 版本更新

新的独立更新器、首次安装和兼容回滚流程见 [部署与更新说明](docs/release/docker-updates.md)，本轮实际验证范围见 [交付记录](docs/refactor/08-release-updates.md)。生产更新为短暂停机的镜像替换，不是 Vite HMR；发布前需完成 Docker 和服务器验收，不要覆盖已有数据库或上传真实秘密。
