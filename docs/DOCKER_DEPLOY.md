# Docker 部署与验收

## 1. 构建与首次启动

需要 Docker Engine / Docker Desktop（Linux containers）、Docker Compose plugin。Ubuntu 还需要 `curl`、`openssl`。
在项目根目录运行：

```bash
chmod +x deploy-ubuntu.sh
./deploy-ubuntu.sh
```

脚本从根目录 `.env.example` 创建 `.env`，为 JWT、配置加密、管理员密码和 PostgreSQL 密码分别生成随机值，然后构建启动。
已有 `.env` 不会被覆盖。不要把 `.env`、私钥、数据库或备份提交到 Git。

也可手动复制模板，填写 `JWT_SECRET`、`API_CONFIG_ENCRYPTION_KEY`（各至少 32 个字符）、
`ADMIN_PASSWORD`（至少 12 字符、最多 72 个 UTF-8 字节）和 `POSTGRES_PASSWORD` 后运行：

```bash
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 180
docker compose ps
docker compose exec -T app node -e "fetch('http://127.0.0.1:3001/api/health').then(async r => { if (!r.ok) process.exitCode = 1; console.log(await r.json()); }).catch(() => process.exit(1))"
```

默认只发布到宿主机 `127.0.0.1:3001`，管理员入口是 `/admin/login`。从个人电脑访问远程服务器可先用 SSH 隧道：
`ssh -L 3001:127.0.0.1:3001 user@server`。

## 2. 服务拓扑

| 服务 | 作用 | 说明 |
| --- | --- | --- |
| `postgres` | 平台数据库（任务记录、配额、配置、审计） | 数据卷 `postgres-data`，默认只绑定 `127.0.0.1:5432` |
| `redis` | BullMQ 生成队列（任务指针 + 重试退避） | 开启 AOF 持久化，数据卷 `redis-data`，默认只绑定 `127.0.0.1:6379` |
| `migrate` | 一次性 schema 迁移门禁 | 成功执行 `prisma migrate deploy` 后退出；app / worker 依赖它成功 |
| `app` | HTTP API + 前端静态资源 | 门禁通过后启动；提交任务后立即返回 pending id，`SKIP_DB_MIGRATIONS=true` |
| `worker` | 消费生成队列，执行上游调用与落盘 | 与应用同镜像，`command: node dist/worker.js`，`SKIP_DB_MIGRATIONS=true` |

容器内的健康探针从回环地址访问；宿主机匿名请求 `/api/health` 可能得到 401，不能据此判定数据库或 Worker 故障。

只有 `app` 需要对外暴露。`postgres`、`redis` 保持回环绑定即可，容器之间通过服务名互联。

## 3. 公网与反向代理

推荐宿主机 Nginx/Caddy 处理 HTTPS，代理至 `127.0.0.1:3001`。保持 `APP_BIND_HOST=127.0.0.1`。
设置 `PUBLIC_APP_URL=https://你的域名`；单层代理可设置 `TRUST_PROXY=1`，前提是应用端口不允许绕过反代直接访问。
反代必须覆盖而非盲目信任外部传入的 `X-Forwarded-For`。例如 Nginx 使用
`proxy_set_header X-Forwarded-For $remote_addr;` 和 `proxy_set_header X-Forwarded-Proto $scheme;`。

`TRUST_PROXY` 支持 `false`、非负整数字符串、`loopback` / `linklocal` / `uniquelocal`、
完整 IP 或 CIDR，以及用逗号分隔的 IP/CIDR 列表。容器内看到的对端可能是 Docker 网关，不是宿主机回环地址。
使用网段策略前先确认实际代理来源，不能照抄一个任意网段。

若只做受控网络的直接访问，可设置 `APP_BIND_HOST=0.0.0.0`，同时保持 `TRUST_PROXY=false`，限制防火墙来源。
不要把未加密的管理员登录直接暴露到公网。反代的请求体上限需要覆盖业务最大 64MB 请求，
图像生成、视频轮询的代理超时也应与实际业务耗时匹配。

## 4. 数据持久化与重启

三个命名卷：

- `app-data`（可被 `APP_DATA_VOLUME` 改名）挂载到 `/data`：`/data/uploads`、`/data/videos`、`/data/logs`。
- `postgres-data`：PostgreSQL 数据目录。
- `redis-data`：Redis AOF 文件。

**图片任务不会因重启丢失**：任务记录在 PostgreSQL（`GeneratedImage`），队列指针在 Redis（AOF）。
worker 启动时会对账所有 pending/running 任务，把缺失的队列任务重新入队；
失败任务由队列按 5s 指数退避重试最多 3 次，最终失败后自动回退当天配额。

停机宽限期是 90 秒。`app` 会等待本地请求排空后关闭；`worker` 会等待正在执行的生成任务（最多 20 秒），
未完成的任务保留在队列中，下次启动继续执行。后台存储目录不要改到 `/data` 以外，否则更换容器后文件可能丢失。
日常重启使用 `docker compose restart`；重启后再次检查 health、管理员登录、配置和媒体访问。
**不要执行 `docker compose down -v`，也不要删除数据卷。**

## 5. 更新与回滚

单副本更新会有短暂切换。先运行构建与测试，给当前运行镜像打单独的回退标签，再阻止新任务并确认 API 请求排空、队列 active / queued 均为 0。不要在上游仍生成图片时直接重建容器。

```bash
docker compose build app
# 确认备份、排空和迁移兼容性后使用同一镜像更新 API / Worker
docker compose up -d --no-build --wait --wait-timeout 240
docker compose ps
docker compose logs --tail=50 migrate
```

保留 migrate 门禁，不能使用 `--no-deps` 绕过它。API / Worker 使用同一个 APP_IMAGE；更新后核对健康、业务时区、品牌和原有配置。

仓库已有质量检查和标签触发的 GHCR 构建工作流；它们需要以本目录作为仓库根目录，并完成发布权限与镜像访问配置后才能实际工作。本机子目录有工作流文件不等于已在 GitHub 运行。只有已发布可拉取的远程 APP_IMAGE，才使用 pull 和 up --no-build。

本轮未改数据库结构，保留旧镜像可回退应用；有 schema 改动的版本必须先验证向后兼容性。expand-contract 是发布规则，不能假设任意旧代码都能读取新结构。无法兼容时在独立库/卷恢复备份并验收后切换。

## 6. 备份

同时保管对应版本的源代码/镜像、数据库、媒体、Redis 和环境密钥。备份与发布源码分开存放；丢失 API_CONFIG_ENCRYPTION_KEY 将无法解密供应商配置。已有生成任务时先停止写入入口并排空，备份期间停止 app / worker。

Windows PowerShell 示例：先让 pg_dump 在容器内写文件，再通过 compose cp 复制，避免旧版 PowerShell 文本重定向损坏二进制文件。每次使用独立备份目录。

```powershell
$backupDir = Join-Path (Get-Location).Path ('.aiproject/backups/' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $backupDir | Out-Null
docker compose stop app worker
if ($LASTEXITCODE -ne 0) { throw '停止应用失败' }
docker compose exec -T postgres sh -c 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /tmp/tuhui-before-update.dump'
if ($LASTEXITCODE -ne 0) { throw '数据库备份失败' }
docker compose exec -T postgres pg_restore --list /tmp/tuhui-before-update.dump | Out-Null
if ($LASTEXITCODE -ne 0) { throw '备份目录校验失败' }
docker compose cp postgres:/tmp/tuhui-before-update.dump (Join-Path $backupDir 'postgres.dump')
if ($LASTEXITCODE -ne 0) { throw '复制数据库备份失败' }
Copy-Item -LiteralPath '.env' -Destination (Join-Path $backupDir '.env.private')

# 从实际 app 容器读取媒体卷名，兼容 APP_DATA_VOLUME 自定义值
$appContainer = docker compose ps --all --quiet app
$dataMounts = docker inspect --format '{{json .Mounts}}' $appContainer | ConvertFrom-Json
$dataVolume = ($dataMounts | Where-Object { $_.Destination -eq '/data' -and $_.Type -eq 'volume' }).Name
$runtimeImage = docker inspect --format '{{.Image}}' $appContainer
if (-not $dataVolume -or -not $runtimeImage) { throw '媒体卷或运行镜像不存在' }
docker run --rm --network none --read-only --user 0:0 --entrypoint tar --mount "type=volume,source=$dataVolume,target=/source,readonly" --mount "type=bind,source=$backupDir,target=/backup" $runtimeImage -czf /backup/media.tar.gz -C /source .
if ($LASTEXITCODE -ne 0) { throw '媒体备份失败' }
```

Redis 在 API / Worker 停止后执行 SAVE，并通过相同的只读挂载方式保存实际 Redis 卷；不要把仍有写入的 AOF 目录当作一致性快照。备份成功后按第 5 节升级；仅做备份时可 start 原 app / worker，若使用了文件维护标记还需显式解除它。

pg_restore --list 只验证备份目录可读，不能代替恢复演练。在新的空数据库和独立媒体卷恢复，验证记录数、媒体读取、密钥解密和迁移历史；不要覆盖正在运行的已初始化数据库。本轮实测记录见 verification/workbuddy-review-20261025/。

## 7. 迁移与兼容性

PostgreSQL 使用 `backend/prisma/migrations/` 基线，全新部署直接 `docker compose up -d --build`。
迁移已有实例前备份数据库、Redis、媒体卷和 `API_CONFIG_ENCRYPTION_KEY`。新写入配置复用 AES-256-GCM，
并使用独立的 `site-config:<配置键>` 认证上下文；旧明文配置可在启动时原子迁移。
未知格式或无法认证的密文会拒绝启动，不会当成明文或覆盖原值。

## 2026-10-25 本机部署与升级说明

本机当前应用入口是 127.0.0.1:3001，数据库和 Redis 宿主端口分别为 5433 / 6380。旧 4318 与本机 Docker 库相互独立。业务自然日由 APP_TIMEZONE 决定，默认 Asia/Shanghai；已有历史额度时改变时区需要单独验证桶边界。

单副本 Compose 更新会替换容器，不是零停机滚动发布。先测试并构建、保留旧镜像，阻止新任务并确认排空，再执行替换和健康验证。新旧环境密钥不同的供应商密文不能直接迁移；恢复在新的临时数据库和媒体卷演练，不把旧 SQL 直接导入正在运行的已初始化库。完整细则见 SECONDARY_DEVELOPMENT_PLAN.md。
