# AI 产品图创作平台

围绕产品项目、平台规范、正式素材和个人创作规则，组织文字策划、方向试样与图片任务的 Web 应用。

**v1.0.0 已正式发布（2026-09-08）**，发布源码为 `90955da`。应用镜像、独立更新器及部署包已通过 GitHub 构建与发布校验。**发布不等于服务器安装成功：目标服务器安装和健康验收尚未完成。**

> 默认分支 `main` 提供完整项目目录和当前文档；后续开发在独立工作分支进行并验证后合入。已发布的 `v1.0.0` 标签保持原源码，不随文档更新移动。没有改变仓库或镜像可见性，也没有自动选择开源许可证。

## 项目概览

| 项目 | 说明 |
| --- | --- |
| 前端 | React、TypeScript、Vite；Windows 本地热更新 |
| 后端 | Express、TypeScript、Prisma 5、SQLite |
| 图片任务 | 服务端持久化试样任务、租约、分阶段保存与恢复 |
| 模型接入 | 管理后台配置；Sub2API 目录同步与集中调用绑定 |
| 发布部署 | GitHub → GHCR → Linux/amd64 Docker；独立更新器 |
| 验证基线 | Windows Node 24.18.0；Linux CI/Docker Node 22 |

**已接通**：登录与成员管理、产品项目/平台/方案、正式素材与版本、个人 Skill、文字策划、方向试样、Sub2API 接入、版本管理。

**仍有边界**：新工作流的整套生成、精修审核、导出尚未形成完整闭环；旧画布/图库/产品工具入口不等于这些新流程已经完成。详见[功能状态](docs/features.md)，不要把发布版本号当作全部规划功能的完成证明。

## 快速开始：Docker 部署

### 1. 取得已发布入口

优先从 [v1.0.0 正式发布页](https://github.com/lc020425-lang/ai-drawing-platform/releases/tag/v1.0.0) 下载同一版本的三个文件：

- `ai-drawing-platform-deploy.tar.gz`
- `release-manifest.json`
- `SHA256SUMS`

私有仓库需使用有权限的 GitHub 账号。只在全新的专用暂存目录校验和解包：

```bash
sha256sum --check SHA256SUMS &&
  tar -xzf ai-drawing-platform-deploy.tar.gz
bash deploy.sh --help
sudo bash deploy.sh doctor
```

也可以取得该版本源码；单独 clone 不包含发布时生成的清单：

```bash
git clone --branch v1.0.0 --single-branch https://github.com/lc020425-lang/ai-drawing-platform.git
cd ai-drawing-platform
bash deploy.sh --help
```

### 2. 首次安装

**以下安装命令仅在已校验并解包的部署包目录运行。** 如果选择源码 clone 安装，必须先从同版 v1.0.0 Release 取得三个资产，完成校验后把可信 `release-manifest.json` 放到 clone 根目录，再继续；只有源码时不能直接执行带 `--manifest` 的安装命令。推荐直接使用部署包，不必重复 clone。

目标需已有 **Linux/amd64、rootful 本机 Docker、Compose 和 Bash**。不需要服务器安装 Node/npm。先按[部署指南](docs/release/command-deployment.md)准备专用只读认证文件、确认父目录用途及端口；`app` 目录必须不存在。

```bash
sudo bash deploy.sh install \
  --dir /opt/ai-drawing-platform/app \
  --port 3001 \
  --repo lc020425-lang/ai-drawing-platform \
  --manifest "$PWD/release-manifest.json" \
  --registry-config "$HOME/.config/ai-drawing-platform/registry" \
  --github-token-file "$HOME/.config/ai-drawing-platform/github-token"
```

默认仅监听 **`127.0.0.1:3001`**。域名、HTTPS 由你已有的反向代理配置；脚本不改防火墙、不开放公网管理端口、不操作其他项目。密钥只通过私有文件提供，不能填入命令参数、Git URL 或聊天。

### 3. 安装后的日常命令

```bash
cd /opt/ai-drawing-platform/app
sudo bash deploy.sh status
sudo bash deploy.sh check
sudo bash deploy.sh update
sudo bash deploy.sh logs
sudo bash deploy.sh rollback
```

更新/回滚先显示目标版本并要求确认；不存在兼容回滚目标时会拒绝。生产更新是受控替换应用容器，可能短暂停机，**不是 Vite HMR，也不承诺零停机**。不可用 `down -v`、重新初始化或删除数据库代替更新。

## 快速开始：Windows 开发

**已有已初始化的当前 main 或开发分支工作区**，在项目根目录执行（后加的 `docs:check` 不在已发布的旧标签中）：

```powershell
npm.cmd run dev:status
npm.cmd run dev
npm.cmd test
npm.cmd run build
npm.cmd run docs:check
# 按需停止，只管理本项目的开发进程
npm.cmd run dev:stop
```

- 前端：`http://127.0.0.1:5173`
- 后端健康：`http://127.0.0.1:3001/api/health`
- 日志：`.local/logs/`

**新 clone 不能直接跳到启动。** 请按[Windows 开发指南](docs/development.md)依次完成安全初始化、锁定依赖及必要脚本审查、新建 SQLite 库迁移。不要在当前已有环境上重复初始化。没有模型 Key 时，可先验收登录、项目、页面与资料保存；不要提交模型任务冒充生成成功。

## 项目目录

```text
ai-drawing-platform/
├── .github/             # CI、发布流水线、Issue/PR 与安全报告模板
├── backend/             # API、权限、任务调度、Prisma 与后端测试
├── frontend/            # 页面、业务功能、样式与前端测试
├── deploy/              # 首次安装、独立更新器与生产 Compose 模板
├── docker/              # 镜像入口、依赖脚本策略、SQLite 维护工具
├── release/             # 发布数据兼容性声明
├── scripts/             # 开发、测试、构建、文档与发布工具
├── docs/                # 使用/开发文档及分区保存的历史记录
├── deploy.sh            # 统一 Linux 部署命令
├── Dockerfile           # 应用生产镜像构建
├── compose.yaml         # 本地容器参考，不是正式安装入口
├── package.json         # 根级开发/验证命令，无项目安装依赖
├── CHANGELOG.md         # 版本变更
└── CONTRIBUTING.md      # 贡献与发布约束
```

运行态 `.local/`、`node_modules/`、真实环境文件、数据库和日志不进入 Git。完整说明见[目录地图](docs/project-structure.md)。

## 先读

| 你要做什么 | 文档 |
| --- | --- |
| 找到所有文档 | [文档中心](docs/README.md) |
| 本地开发或新建测试库 | [Windows 开发](docs/development.md) |
| Docker 安装、更新和回滚 | [命令部署](docs/release/command-deployment.md) |
| 确认变量放在哪里 | [配置说明](docs/configuration.md) |
| 配置 Sub2API / 排查重复要 Key | [模型接入](docs/models.md) |
| 了解模块与 API | [架构](docs/architecture.md) · [API 地图](docs/api-map.md) |
| 运行安全验证 | [测试指南](docs/testing.md) |
| 排障或判断完成范围 | [故障排查](docs/troubleshooting.md) · [功能状态](docs/features.md) |
| 提交代码、报告问题 | [贡献指南](CONTRIBUTING.md) · [安全报告](.github/SECURITY.md) |
| 看版本或历史证据 | [变更记录](CHANGELOG.md) · [首发记录](docs/refactor/11-first-release.md) · [历史索引](docs/history/README.md) |

不把真实 `.env`、模型 Key、SSH 私钥、生产数据库、用户图片或部署凭据放进 Issue/PR。目录和文档整理不代表已经完成生产验收或新增任何模型能力。
