# 管理员版本检测、更新与回退

管理后台的“版本管理”显示正在运行的构建版本、GitHub 正式发布、更新执行状态及可回退版本。侧栏版本入口便于查看当前版本与刷新检查。版本检查可以独立使用；执行更新需要在原 Docker 宿主机安装独立更新器。

## 版本来源

| 信息 | 来源 |
| --- | --- |
| 当前版本 | 镜像中 `/app/release.json`，由构建过程生成 |
| 版本号 | 根目录 [`VERSION`](../VERSION)，当前为 `1.2.3` |
| 版本检测 | `UPDATE_GITHUB_REPOSITORY` 指定的 GitHub Releases，默认 `lc020425-lang/ai-drawing-platform` |
| 可安装目标 | 正式 Release 的 `tuhui-release.json`，包含本仓库镜像的不可变摘要 |
| 可回退目标 | 此宿主更新器持久记录的上一版本，包含其镜像与数据兼容信息 |

根版本与前后端包版本现统一为 `1.2.3`；运行镜像仍以打包的 `release.json` 为准。源码运行显示源码构建信息；原 SQLite `v1.0.0` 标签没有当前 PostgreSQL 发布清单，不会被当作可安装或可回退目标。

后台只读取正式版本，跳过草稿、预发布与无效标签；最近发布候选有明确数量上限。正常检查缓存 20 分钟，手动“检查更新”重新请求 GitHub 并受限流保护。普通状态读取快速返回已有目录并在需要时后台刷新；执行状态轮询不等待 GitHub 网络请求。读取私有仓库失败、超时或清单无效时，页面显示错误及上次检查时间；旧缓存会标为过期。

## 使用面板

1. 打开 `/admin/dashboard` 的“版本管理”，核对当前版本、提交与更新器连接状态。
2. 点击检查更新，查看目标版本说明和 GitHub 发布链接。
3. 对可安装版本选择更新，在确认框核对目标版本后提交。服务端重新校验发布信息与当前版本，页面开始轮询持久执行状态。
4. 更新器暂停新业务，等待已接受任务结束，检查数据库和共享存储，备份后同时切换 API 与 Worker，再检查运行版本和健康。
5. 需要回退时选择更新器记录的上一版本。回退也会等待排空和备份，通过兼容性检查后切换镜像。

切换期间浏览器连接可能短暂中断。页面重新连接后继续读取服务端记录；刷新页面不会重新提交同一更新。浏览器提示请求断开时，先查看持久操作状态，避免把连接中断误认为更新失败或再次发起操作。

新版宿主更新器在排空、停写后备份数据库、登记的配置与媒体卷，独立恢复和空间需求见[上线核对](ARCHITECTURE_REPAIR_2026-11-18.md)。旧格式备份不能恢复丢失的媒体卷。

回退保留当前数据库、媒体、账号与密钥，不自动恢复旧数据库备份，因此不会刻意抹去更新后产生的业务数据。若业务需要恢复历史数据，应按独立恢复计划操作。

## 安装宿主更新器

支持已部署 PostgreSQL + Redis + `app` + `worker` + `migrate` 的单一 Docker Compose 项目。更新器运行在 Linux 宿主机，使用 Python 标准库、Docker Engine、Compose plugin 和 systemd。宿主配置固定项目目录、Compose 文件、项目名称及允许使用的 GitHub/GHCR 仓库；面板不接受任意镜像、路径或命令。

项目目录、Compose/环境/更新器配置及其祖先路径必须归 root 所有，且不能由组或其他用户写入；私有环境文件还必须禁止其他用户读取。普通用户可写的检出目录不能直接交给 root 更新器执行，应先由运维建立受保护的部署目录。不要用放宽权限绕过安装或基线检查。

安装文件位于 [`updater/`](../updater/)，可选 Compose 覆盖分别为根目录的 [`compose.updater.yaml`](../compose.updater.yaml) 和历史部署结构的 [`deployment/compose.updater.yaml`](../deployment/compose.updater.yaml)。选择与现有部署相同的一套基础 Compose，保留原来的项目名称、网络、卷和环境文件；不要为启用更新器重新创建生产数据库。

使用 [`updater/install.py`](../updater/install.py) 登记原部署并安装服务。以下以 `/srv/ai-drawing-platform`、Compose 项目 `ai-drawing-platform` 为示例，必须替换为现有的绝对目录和项目名：

```bash
sudo python3 /srv/ai-drawing-platform/updater/install.py \
  --project-directory /srv/ai-drawing-platform \
  --project-name ai-drawing-platform \
  --compose-file /srv/ai-drawing-platform/compose.yaml \
  --compose-file /srv/ai-drawing-platform/compose.updater.yaml \
  --env-file /srv/ai-drawing-platform/.env \
  --start
```

若现有部署使用 `deployment/compose.yaml`，应对应指定该文件、`deployment/compose.updater.yaml` 和原来的 `.env`，并用 `--private-file` 登记 `runtime.env` 以便纳入备份。默认应用用户组为 `1000`，定制镜像需核对后使用 `--socket-group`。安装器遇到既有配置会拒绝覆盖。

安装会创建 `/etc/tuhui-updater/config.json`、`tuhui-updater.service`、独立机器令牌和宿主状态目录；`--start` 只启动更新器服务，不重建业务容器。应用只读挂载运行目录，不挂载 Docker socket。

随后按原部署方式手动接入本版基线及可选 Compose 覆盖，核对 API/Worker 使用相同镜像、原数据库和媒体卷。推荐使用正式发布的固定摘要镜像；本地构建必须将完整源码提交作为 `APP_REVISION` 构建参数写入元数据，`unknown` 提交无法登记为可恢复基线。首次状态读取会核实镜像、实际迁移文件、数据库迁移记录与持久化存储，再登记基线。

在对应的 Git 检出目录可以构建明确标识提交的源码基线：

```bash
TUHUI_REVISION="$(git rev-parse HEAD)"
docker build --build-arg APP_REVISION="$TUHUI_REVISION" \
  --build-arg APP_BUILD_TYPE=source \
  -t ai-drawing-platform:managed-baseline .
```

这一步只构建镜像；随后按原部署流程人工将 API 与 Worker 一起切换到它并验证，不能重置原数据库。源码基线具有完整提交、有效构建元数据和匹配的实际迁移记录时，可以自动升级到后续兼容的正式发布；没有提交身份的源码运行仅支持版本检测。

登记后在 `/var/lib/tuhui-updater/state` 生成两个独立文件：

| 文件 | 作用 |
| --- | --- |
| `compose.lock.json` | 与当前容器核对后的封存部署配置，固定存储身份、完整环境、网络、端口、命令及服务身份，并固定 PostgreSQL/Redis 镜像 |
| `image.override.json` | 固定 `app`、`worker`、`migrate` 的当前镜像，随更新/回退调整 |

`compose.lock.json` 含解析后的密码与密钥，必须保留 root 私有 `0600` 权限，不能提交仓库或发送给他人。自动切换只使用这份封存配置和镜像覆盖，不重新读取原 YAML、include 或环境文件，避免文件漂移把数据卷、凭据或网络切到其他位置。

登记后的手动 Compose 命令也必须使用 `compose.lock.json` 为基础，并将 `image.override.json` 放在所有 `-f` 参数的最后。例如在上述项目中：

```bash
sudo docker compose --project-name ai-drawing-platform \
  --project-directory /srv/ai-drawing-platform \
  -f /var/lib/tuhui-updater/state/compose.lock.json \
  -f /var/lib/tuhui-updater/state/image.override.json ps
```

原 YAML/环境文件的修改不会自动修改封存配置。确需调整环境、端口或网络时，先停止更新器，在独立人工运维流程中完成并验证同一镜像的配置变更，再以 root 执行 `python3 /opt/tuhui-updater/ctl.py reseal` 重新核对并封存，随后恢复服务。`reseal` 要求没有活动操作、维护或待恢复状态，并会保留旧封存配置；它不能代替版本升级或数据库迁移。

版本或数据库结构需要人工变更时，应保留更新器状态与备份，完成独立升级和恢复演练后重新建立经核验的基线。不要删除状态目录来强行接受一个未知运行版本。

### 本地源码构建的身份

Windows 和 Linux 均可运行 `node scripts/build-local-image.cjs --deploy`。脚本对实际构建输入计算 SHA-256，并一次构建供 app、worker 和 migrate 共用的镜像。若工作区包含未提交的构建输入，提交标识为 `完整SHA-dirty.内容摘要`，健康接口和管理后台都会保留这个区别；这类源码镜像不能冒充正式发布或注册自动回退基线。源码身份另存于忽略的 `.aiproject/build/source.json`，文件不含凭据。干净提交会记录完整提交号。构建期间文件变化会阻止自动部署。

### 私有仓库凭据

两条连接分别授权：

| 连接 | 所需配置 |
| --- | --- |
| API 检查 GitHub Releases | 应用设置 `UPDATE_GITHUB_TOKEN_FILE`，或使用 `UPDATE_GITHUB_TOKEN`；令牌仅需该私有仓库的只读内容权限 |
| 宿主独立核验发布清单 | 更新器根配置的 `githubTokenFile`，安装默认 `/var/lib/tuhui-updater/run/github-token`；宿主会重新获取目标发布，不能只信任应用传来的结果 |
| 宿主拉取 GHCR 私有镜像 | 使用具有相应包读取权限的凭据登录配置的 `registryDirectory`，默认 `/var/lib/tuhui-updater/registry`；保留该目录为宿主私有 |

可选 Compose 默认让 API 与宿主共用上述 GitHub 令牌文件，也可以分别配置只读令牌。通过受控终端安全编辑该文件，保留安装器设置的 root 所有权及 `0640` 权限；使用 `docker --config /var/lib/tuhui-updater/registry login ghcr.io` 为该独立目录登录私有镜像仓库。不要将凭据写入源码或命令参数。

令牌文件由 Compose 显式挂载；仅在根 `.env` 中添加变量不会自动传入容器。后台界面不收集、回显或保存 GitHub Token。

### 应用与更新器的连接

| 应用变量 | 约定 |
| --- | --- |
| `UPDATE_SOCKET_PATH` | `/run/tuhui-update/updater.sock`，宿主更新器 Unix socket |
| `UPDATE_TOKEN_FILE` | `/run/tuhui-update/token`，独立机器令牌文件 |
| `UPDATE_MAINTENANCE_FILE` | `/run/tuhui-update/maintenance.lock`，API 与 Worker 共用维护标记 |
| `UPDATE_GITHUB_REPOSITORY` | 默认 `lc020425-lang/ai-drawing-platform`，与宿主根配置保持一致 |
| `UPDATE_GITHUB_TOKEN_FILE` / `UPDATE_GITHUB_TOKEN` | 私有发布读取凭据，文件配置优先 |

更新器未安装、socket 不可用或当前镜像缺少元数据时，版本检查仍可显示检测结果，但执行按钮会给出不可用原因。已有旧镜像不能依靠新面板完成首次自我升级。

### 个人模式与宿主服务升级

个人版要求发布清单、目标镜像和宿主更新器均支持 `personal-edition-v1` 能力。应用会拒绝使用未声明此能力的旧宿主服务执行更新或回退；宿主会再次核验目标实际镜像，避免旧版本忽略个人账号限制。团队版仍兼容缺少该能力字段的旧构建，数据库等兼容检查继续生效。

应用镜像更新不会自动替换宿主 `/opt/tuhui-updater` 中的脚本。升级已有宿主服务前，先确认没有进行中的更新、维护或待恢复操作，保留配置、状态、令牌和备份。停止 `tuhui-updater.service`，从本次已核验的源码部署副本替换安装目录中的 `daemon.py`、`security.py` 和 `ctl.py`，保持 root 所有、`0755` 权限，再启动服务并检查面板状态。安装器会拒绝覆盖已有配置，不能通过删除状态目录来重装。

模式切换本身是部署配置变更，必须同时更新 API 与 Worker 并按前述流程重新封存；详见[个人版与团队版](PERSONAL_TEAM.md)。

## 自动更新与回退的边界

发布清单必须满足：

- 正式标签 `vX.Y.Z` 与根 `VERSION` 一致，提交为完整 SHA，构建类型为 `release`。
- `dataEpoch` 为 `postgres-v1`，镜像为本仓库 `ghcr.io/...@sha256:...` 的固定摘要。
- `migrations` 是按名称排序的迁移清单，每项记录原始 `migration.sql` 字节的 SHA-256；`schemaFingerprint` 是该清单紧凑 JSON 的 SHA-256。
- 目标清单、目标镜像元数据、当前镜像元数据和数据库已完成的 Prisma 迁移记录一致；存在未完成迁移或结构变更时阻止自动执行。
- 若为个人模式，目标具备 `personal-edition-v1` 能力，且 API/Worker 的模式一致；旧历史镜像缺少该能力时不可自动回退。
- 活动及历史图片、视频、附件目录解析后的真实路径都在共同的 `/data` 持久化挂载内；外部存储路径或符号链接逃逸会阻止自动切换，需要人工检查部署与备份范围。

此兼容策略支持不改变数据库迁移清单的代码版本切换。增加、删改迁移或改变数据代次时，先按[运维指南](OPERATIONS.md)设计并演练升级/恢复，再建立新的基线。编辑 SQL 的换行也会改变其原始字节校验值。

更新器在容器外保留操作记录、原镜像、备份和维护标记，防止应用重启使状态丢失。正常更新失败时尝试恢复原镜像；恢复无法确认成功或更新器中途停止时，会保留维护状态并标记需要恢复，不能只清理标记后继续提供业务。

业务容器无法打开面板时，可在宿主读取相同状态或提交记录内的恢复目标：

```bash
sudo python3 /opt/tuhui-updater/ctl.py status
sudo python3 /opt/tuhui-updater/ctl.py rollback --version 1.1.0 --expected-current-version 1.2.0
```

版本参数必须来自状态记录；上例只是调用格式。状态、备份及镜像覆盖文件位于 `/var/lib/tuhui-updater/state`，不能为重试更新而删除整个目录。

备份包括 PostgreSQL dump 与配置快照。媒体卷保留原地；这份更新备份不替代独立媒体备份或灾难恢复方案。不要执行 `docker compose down -v`。

## 发布新版本

1. 合并变更，更新根 `VERSION`，执行构建、测试和迁移兼容检查。
2. 为相同提交创建并推送对应的正式标签，例如版本文件为 `1.1.0` 时使用 `v1.1.0`。
3. Docker 工作流先运行后端、前端及安全门禁，再构建 amd64/arm64 镜像并汇总摘要，完成签名和 SBOM attestation。
4. 仅在上述步骤成功后创建 GitHub Release 并上传 `tuhui-release.json`。手动触发镜像构建不发布可自动安装的 Release。
5. 在隔离环境执行一次升级、故障恢复和上一版本回退，再在生产面板检查目标。

同一版本的安装清单不会被工作流静默覆盖。重试时若已有清单与新生成内容不一致，发布失败，需要核对构建和版本，不应强制替换正在被使用的版本。

## 接口与权限

| 方法与路径 | 行为 |
| --- | --- |
| `GET /api/admin/updates` | 当前构建、缓存的发布目录、更新器状态、操作日志与回退资格 |
| `POST /api/admin/updates/check` | 重新检查 GitHub，空 JSON 对象请求 |
| `POST /api/admin/updates/upgrade` | 提交 `{ "version": "目标版本", "expectedCurrentVersion": "当前版本" }` |
| `POST /api/admin/updates/rollback` | 同样的版本条件，目标限于宿主记录的可回退版本 |

管理员接口验证当前账号与权限。版本条件不匹配或已有操作执行中时返回冲突，避免过期页面覆盖新操作。执行请求返回已登记的异步操作，最终结果继续从状态接口读取。

`/api/internal/update/status` 使用机器令牌供宿主检查排空和版本，不使用管理员浏览器会话。更新状态和恢复相关接口在维护期间仍可读取，普通新增业务被维护门禁阻止。

## 验证记录

元数据生成器测试覆盖迁移字节变化、版本标签、提交、日期、镜像摘要及发布门禁；宿主更新器测试使用受控 Docker/HTTP 替身覆盖状态机和故障边界。项目 API 与界面另有对应回归测试。

当前开发环境没有 Docker Engine 或生产 SSH 连接，真实 Linux 宿主的首次安装、Compose 服务替换、GHCR 登录、备份恢复和健康探针仍需在目标环境验收。

## 隔离容器验证

质量工作流的 `updater-smoke` 在临时 GitHub runner 上构建真实应用镜像，以相同代码、不同版本元数据建立本机历史版本，通过应用挂载的真实 Unix socket 发起回退。它校验 API/Worker 同步替换、原用户/图片记录、媒体字节、加密配置及密钥、持久化卷身份，并将操作产生的 PostgreSQL 备份恢复到独立临时库。测试使用独立项目、内部网络、专用卷且不发布宿主端口，结束后只清理自身资源。

这个任务不上传镜像、不连接生产服务器或模型，不测试实际 GitHub 下载和签名传输；这些边界有独立测试和发布门禁。它不能替代原服务器上的首次验收。结果保存在仅含安全断言和错误代码的 `updater-smoke-report.json` artifact，保留 7 天。
