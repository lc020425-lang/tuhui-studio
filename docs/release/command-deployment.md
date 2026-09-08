# 命令式部署与独立更新器

## 发布状态与适用范围

**v1.0.0 已正式发布（2026-09-08）**，对应已测试源码 `90955da`；应用/更新器镜像、同版清单及部署包已生成并校验。**服务器安装和健康验收尚未完成，发布不等于服务器安装成功。** 开发分支为 `codex/command-deployment`，未合并到 `main`；没有主动更改仓库或镜像可见性。首发资产及固定摘要见 [v1.0.0 发布记录](../refactor/11-first-release.md)。

这里统一使用 `bash deploy.sh doctor/install/status/check/update/logs/rollback`。服务器只需已有的 Linux/amd64、Bash、rootful 本机 Docker Engine 和 Docker Compose 插件；不需要安装宿主机 Node/npm。小型校验程序在固定摘要的官方 Node 22 容器内运行，应用与更新器也在容器内运行。脚本不会安装系统软件、自动启动 Docker daemon、修改防火墙或试探其他服务器。

默认安装目录 `/opt/ai-drawing-platform/app`；应用只绑定 **`127.0.0.1:3001`**。外部域名/HTTPS由你已有的反向代理转发；`--url` 不开放公网监听，也不配置证书。仅支持本机 rootful Docker；远程 Docker context、Docker Desktop、rootless daemon 或不能让 daemon 看到相同绝对工作路径的沙箱不属于已支持目标。

以下 `sudo` 表示已获得目标主机 root 权限；若已登录 root，可省略 `sudo`。先确认独立服务器、父目录、端口和权限，不在未知服务器、现有开发库或其他项目的数据目录试运行安装。Git、归档解包及校验可在操作工作机完成后复制到服务器；它们不是应用运行时的 Node/npm 依赖。

## 1. 从已发布标签取得源码入口（安装推荐下一节的部署包）

在有 Git 和仓库读取权限的工作机执行，可取得首发版本对应源码；单独 clone 源码不包含发布时生成的清单。私有仓库使用你已有的安全 Git 认证，不把令牌嵌进 URL。

```bash
git clone --branch v1.0.0 --single-branch https://github.com/lc020425-lang/ai-drawing-platform.git
cd ai-drawing-platform
bash deploy.sh --help
```

将这份源码的 `deploy.sh` 和 `deploy/` 复制到已确认的 Linux 目标后（或者在该目标直接 clone），先诊断：

```bash
sudo bash deploy.sh doctor
```

`--help` 不需要 Docker，也不会安装任何东西。`doctor` 用于核查运行前提，不代表应用已经安装或生产验收通过。不要用根目录的开发 `compose.yaml` 替代部署命令。

**无法读取可信清单或固定摘要镜像时，`install` 应清楚失败，不会因此创建应用数据库或报告部署成功。** 不要编造版本号、镜像摘要或“最新安装脚本”URL来绕过这个边界。

## 2. 正式 Release bundle（v1.0.0）

从 [v1.0.0 正式发布页](https://github.com/lc020425-lang/ai-drawing-platform/releases/tag/v1.0.0) 取得以下三个同版资产；私有仓库需先登录有读取权限的 GitHub 账号：

- `ai-drawing-platform-deploy.tar.gz`
- `release-manifest.json`
- `SHA256SUMS`

把三者放在全新的专用暂存目录，先核实发布者/仓库/tag，再校验和解包。不要把不同 Release 的文件混在一起。校验和能检查资产一致性，不替代发布来源认证；`SHA256SUMS` 本身不是签名。

```bash
# 在只存放上述三个同版资产的新目录中运行
sha256sum --check SHA256SUMS &&
  tar -xzf ai-drawing-platform-deploy.tar.gz
bash deploy.sh --help
sudo bash deploy.sh doctor
```

校验失败立即停止，不解包、不安装；后续命令也不要继续执行。归档根目录直接是 `deploy.sh`、`deploy/` 和 `release-manifest.json`，不是额外一层源码目录。归档内外的清单字节一致；只解包到空的项目专属目录，不覆盖已有安装目录。若服务器没有解包工具，可在工作机校验、解包后复制这三项运行输入到服务器，无需安装 Node/npm。

## 3. 私有 Release / GHCR 凭证（仅在本机私下准备）

私有镜像拉取与私有 Release 检查是两套权限，不能互相替代：

1. GitHub 文件：为指定仓库创建最小的只读 Contents/Release 凭证，通过私有编辑器写入绝对路径文件，例如 `$HOME/.config/ai-drawing-platform/github-token`，权限为 `0600`。安装传 `--github-token-file FILE`，更新器之后仍需要它访问私有 Release。公有 Release 不需要提供令牌。
2. GHCR：使用只需拉取权限的专用凭证，在**专用 Docker config 目录**登录，而不是全局 `~/.docker`：

```bash
umask 077
mkdir -p "$HOME/.config/ai-drawing-platform/registry"
chmod 700 "$HOME/.config/ai-drawing-platform/registry"
docker --config "$HOME/.config/ai-drawing-platform/registry" login ghcr.io
chmod 600 "$HOME/.config/ai-drawing-platform/registry/config.json"
# github-token 必须已由你私下创建；此命令不写入或显示它的内容
chmod 600 "$HOME/.config/ai-drawing-platform/github-token"
```

在 Docker 的私有交互提示中输入凭证，或使用已审核的秘密管理工具通过 `--password-stdin` 提供；**不要把密码/令牌放进命令行参数、Git URL、截图、日志或聊天，也不要发送给助手。** `--github-token-file` 接收的是文件路径，不是令牌值。

安装先验证原始凭证路径、所有祖先与权限，拒绝链接/硬链接及全局Docker目录。宿主机root在已验证的私有工作目录暂存root所有、0600的副本，解决sudo调用者拥有凭证时容器无法读取的问题；安装只复制其中的 `ghcr.io` 认证到新安装中。不读取全局 Docker 凭证、生产 `.env`、数据库或 SSH 密钥。仅配置外部 `credsStore`/`credHelpers` 而没有可复制 GHCR 认证的目录会被拒绝；不要通过挂载全局凭证目录规避。

运行 `sudo` 时 `$HOME` 可能变化，所以示例显式传入安装前准备好的目录/文件绝对路径（下面命令中的 `$HOME` 在调用 sudo 前由当前 shell 展开）。默认 `--registry-config` 是执行账户的 `~/.config/ai-drawing-platform/registry`，不是 `~/.docker`。

## 4. 首次安装（只接受全新目标）

只有取得真实的同版清单和可读取的固定摘要镜像后再运行。父目录需提前确认并建立；**目标 `app` 目录必须不存在，连空目录也不会覆盖**。下例父目录只属于本项目，不是其他应用或 Git 工作区：

```bash
sudo mkdir -p /opt/ai-drawing-platform
sudo chmod 750 /opt/ai-drawing-platform

# 私有仓库/镜像：三项认证路径都由你事先私下准备
sudo bash deploy.sh install \
  --dir /opt/ai-drawing-platform/app \
  --port 3001 \
  --repo lc020425-lang/ai-drawing-platform \
  --manifest "$PWD/release-manifest.json" \
  --registry-config "$HOME/.config/ai-drawing-platform/registry" \
  --github-token-file "$HOME/.config/ai-drawing-platform/github-token"
```

若 Release 和两个镜像均可公开读取，可省略两个凭证选项；这不是当前包已公开的承诺。使用其他域名时，仅在自己的 HTTPS 反向代理已配置好后加 `--url ORIGIN`（例如 `--url https://your-domain.example`；该域名是需替换的占位示例）。自定义 `--port` 只改变回环端口。

清单选择顺序：显式 `--manifest FILE` → 与入口同目录的 bundle `release-manifest.json` → `--repo` 指定仓库的最新稳定 Release。因此 bundle 安装默认固定在其同版清单；源码安装未指定清单时才查询 Release。不存在首个 Release、认证失败、清单无效或路径不可见时不猜测镜像、不回退到 `latest`。

安装准备会在新目录生成随机 JWT/加密/管理员秘密、机器令牌与全新的持久数据布局，并复制命令入口。秘密只保留在受限文件中，不打印；管理员初始配置仅在目标服务器的 `secrets/app.env` 私下查看。不会拿本机开发密码或数据库当生产配置。脚本只启动本项目 app/updater、等待健康检查，不自动升级更新器自己。

失败时保留工作目录/部分安装供检查，不自动删除、reset、覆盖或重试覆盖。路径错误、已有数据或恢复状态必须先人工核查；不要用重复首次安装代替迁移、恢复或升级。部分目录存在也不表示数据库已初始化或安装成功。

### 参数与命令契约

| 入口参数 | 含义 / 适用范围 |
| --- | --- |
| `--dir ABS` | 独立安装的规范绝对路径；默认 `/opt/ai-drawing-platform/app`。管理命令也显式指定同一目录。 |
| `--port N` | 首次安装的回环端口；默认 `3001`，不会切换成 `0.0.0.0`。 |
| `--url ORIGIN` | 首次安装的浏览器访问 origin，不含路径/查询参数；不修改反向代理。 |
| `--repo OWNER/REPO` | 首次安装的可信 GitHub 仓库；默认 `lc020425-lang/ai-drawing-platform`。 |
| `--manifest FILE` | 首次安装的已确认发布清单文件。 |
| `--github-token-file FILE` | 首次安装读取的私有 GitHub 只读令牌文件，不是令牌参数。 |
| `--registry-config DIR` | 首次安装的专用 Docker config 目录，只复制 GHCR 认证。 |
| `--yes` | 显式同意命令要求的变更；自动更新/回滚前须已经明确操作后果。 |

未知、重复、缺少值或对当前命令不适用的参数都会被拒绝。不要给 `deploy.sh` 使用底层安装器的 `--directory`/`--repository`，也不要传 updater 内部的 `--version`、任意 API URL、token 值或 shell 指令。`bash deploy.sh --help` 是当前入口的参数帮助。

## 5. 日常状态、检查、更新、日志和兼容回滚

安装会保存入口，不依赖日后仍保留源码 clone。始终使用目标安装的完整路径，避免切换工作目录后误管别的项目：

```bash
sudo bash /opt/ai-drawing-platform/app/deploy.sh status --dir /opt/ai-drawing-platform/app
sudo bash /opt/ai-drawing-platform/app/deploy.sh check --dir /opt/ai-drawing-platform/app
sudo bash /opt/ai-drawing-platform/app/deploy.sh update --dir /opt/ai-drawing-platform/app
sudo bash /opt/ai-drawing-platform/app/deploy.sh logs --dir /opt/ai-drawing-platform/app
sudo bash /opt/ai-drawing-platform/app/deploy.sh rollback --dir /opt/ai-drawing-platform/app
```

- `check` 只检查稳定版本，不升级。私有 Release 的持续检查/更新需要首次安装时提供的 `--github-token-file`，仅 GHCR 登录不够。
- `update` 先选择并显示确切新版本，再请求交互确认；确认后不会重新选版本。无人值守且已经获批时可显式加 `--yes`。已经是当前版本不会发起升级。
- `rollback` 只选择更新器明确提供、兼容且可用的回滚版本，同样先显示版本再确认；无兼容版本会失败，不通过重装强退数据库。
- `logs` 输出经过筛选的操作阶段信息，不输出原始 Docker/provider 日志或令牌。状态也只投影允许公开的字段。
- 更新/回滚只提交一次，再等待同一个操作 ID 的终态。断连、超时或丢失响应不代表服务端没有接受操作；不要重复提交“试试看”，先查 `status`。`failed`、`interrupted`、需要恢复以及等待超时保持非零退出，不报假成功。

所有 Compose 操作固定本安装的 project、`compose.yaml` **和** `control/image.override.json`。不 shell source `install.env`，不执行 `down -v`、prune 或其他项目操作。更新器持有 Docker socket，是高权限控制面；它不对外发布管理端口，不接受任意目标 URL、镜像或路径。应用升级不是 Vite HMR，可能短暂停机；更新器自身升级需独立审核安排。

## 6. 发布包与验证边界

维护者的发布流水线在相同 tagged source 的检查通过、稳定 tag/revision 与 Release 不存在性得到肯定核实后，才推送 app/updater 固定摘要镜像；生成并独立验证 manifest 后，再执行 `scripts/release/package-deploy.cjs`。packager 再次校验 tag、GHCR 仓库、两个摘要，以及 version/revision/builtAt/schemaFingerprint/dataEpoch 与该次 build metadata 完全一致。

归档使用逐个路径的显式 allowlist：Bash 入口、部署 Compose YAML、setup/commands/updater 的已审查 `.cjs` 和上述 manifest。不是整个源码树或 `.cjs`/YAML 通配符归档；不含 `.git`、任何 `.env`、安装秘密、数据库、日志、本机 `.local`/`local`、`node_modules`、未审查文件或链接。缺少必需文件、符号链接/目录 junction/硬链接、异常文件类型、过大输入和不安全 Bash 字节会失败，不生成“少文件也成功”的包。

`SHA256SUMS` 覆盖压缩包和独立 manifest。校验通过后，流水线保留发布前的第二次 tag/revision/Release 缺席核查，以 `--verify-tag` 一次附上 manifest、bundle、checksums；任何检查失败均停止，不加 `continue-on-error`，不对已存在资产 clobber。

离线回归入口为 `node --test scripts/testing/deploy-bundle.test.cjs`（开发/CI 使用，**不是服务器安装步骤**）。包内容检查与静态工作流检查不等于已完成正式 Release、实际私有 registry 拉取或真实服务器健康验收。

## 保留的操作与历史参考

- [底层首次安装、数据目录、备份与兼容回滚边界](./docker-updates.md)：保留其低层说明；普通运维优先使用本文入口，不叠加两套首次安装流程。
- [独立更新器交付记录](../refactor/08-release-updates.md)。
- [后续 Docker 容器验收记录](../refactor/09-docker-container-acceptance.md)。
- [命令部署实现计划](../plans/command-deployment.md)。
- [历史开发检查点](./preview-checkpoint.md)：历史分支/当时验证结果不替代本次版本确认。
