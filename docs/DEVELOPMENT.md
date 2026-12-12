# 图绘 TUHUI · 开发指南

本文对应当前源码的 React 前端、Express API 和独立生成 Worker。生产数据库为 PostgreSQL，图片任务队列依赖 Redis。仓库根目录没有统一的 npm 工作区，前后端分别安装和执行命令。

## 环境要求

| 组件 | 要求与用途 |
| --- | --- |
| Node.js / npm | 建议 Node.js 22；后端 `engines` 最低为 `>=20.19.0`，CI 和默认 Docker 镜像使用 22 |
| PostgreSQL | 根 Compose 使用 PostgreSQL 16，Prisma 当前 schema 的 provider 为 `postgresql` |
| Redis | 根 Compose 使用 Redis 7，API 投递图片任务，Worker 消费任务 |
| Python 3 | 使用 AICAT 图片通道时需要；默认 Docker 镜像已安装 |
| Docker Compose v2 | 可选，用于启动依赖服务或完整生产栈 |

Python 图片模块 `backend/python/image_to_image_dual_988665.py` 使用标准库即可运行；`httpx[http2]`、`requests`、`Pillow` 是可选增强依赖。只使用其他通道时，不需要另外安装这组 Python 包。

## 安装与配置

在项目根目录执行：

```bash
npm --prefix backend ci
npm --prefix frontend ci
cp backend/.env.example backend/.env
```

编辑 `backend/.env`，至少设置：

- `DATABASE_URL`：连接开发用 PostgreSQL 数据库，账号、密码、库名与实际服务一致。
- `REDIS_URL`：默认 `redis://127.0.0.1:6379`。
- `JWT_SECRET` 和 `API_CONFIG_ENCRYPTION_KEY`：分别生成独立随机值，建议各 64 个十六进制字符。开发环境同样强制校验加密密钥至少 32 字符。
- `ADMIN_USERNAME`、`ADMIN_PASSWORD`：首次创建管理员及同步引导管理员凭据，勿使用模板默认密码部署共享环境。

可分别执行两次以下命令生成密钥，每次复制一个不同的输出：

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

环境变量分层与常用配置见 [CONFIGURATION.md](CONFIGURATION.md)。`.env` 中的真实值仅保留在本机，不应提交。

如果已有 PostgreSQL 和 Redis，直接使用对应连接地址。若用根 Compose 启动开发依赖，还需先准备根目录 `.env`：

```bash
cp .env.example .env
# 编辑根 .env，填写 POSTGRES_PASSWORD、JWT_SECRET、API_CONFIG_ENCRYPTION_KEY、ADMIN_PASSWORD
docker compose up -d postgres redis
```

Compose 会校验完整配置中的必填变量，即使只启动这两个服务也要填齐。随后将 `backend/.env` 的 `DATABASE_URL` 密码改为根 `.env` 的 `POSTGRES_PASSWORD`；开发模板中的 `ai_drawing` 密码只是示例。应用直接运行在宿主机时使用 `127.0.0.1` 和映射端口，不能使用容器内的 `postgres`、`redis` 主机名。

## 数据库初始化

```bash
npm --prefix backend run db:generate
npm --prefix backend run db:migrate:deploy
```

`db:generate` 生成 Prisma Client；`db:migrate:deploy` 应用仓库内已提交迁移。API 启动时会自动创建或同步引导管理员、补齐站点配置和电商平台默认数据；需要单独执行时可运行：

```bash
npm --prefix backend run db:seed
```

修改 schema 后，在独立开发数据库执行 `npm --prefix backend run db:migrate -- --name <变更名>`，检查生成的 SQL 并提交迁移文件。不要在生产环境执行 `migrate dev` 或用 `db push` 替代升级迁移。`backend/prisma/migrations-sqlite-legacy/` 仅用于保留旧迁移，当前部署不会执行它。

## 启动真实开发环境

保持 PostgreSQL 和 Redis 运行，并在三个终端中分别执行：

```bash
# 终端一：HTTP API，默认 127.0.0.1:3001
npm --prefix backend run dev
```

```bash
# 终端二：图片生成队列 Worker，必须与 API 使用相同数据库、Redis 和媒体目录
npm --prefix backend run worker:dev
```

```bash
# 终端三：前端 Vite，默认 5173
npm --prefix frontend run dev
```

访问 `http://localhost:5173/login`，使用配置的管理员账号登录，进入 `/admin/dashboard` 配置图片通道、模型与语言模型。`/admin/login` 是兼容入口，会跳转统一登录页。工作台入口为 `/workspace`，Agent 入口为 `/agent`。

Vite 将 `/api`、`/uploads`、`/videos` 代理到本机 API。前端默认端口 5173，API 默认端口 3001；修改 `backend/.env` 的 `PORT`、`FRONTEND_PORT` 后需重启进程。`frontend/vite.config.ts` 也支持 `BACKEND_PORT`、`VITE_BACKEND_PORT`、`VITE_HOST` 和 `VITE_ALLOWED_HOSTS`；端口均使用 `strictPort`，被占用时会直接报错。Vite 默认监听 `0.0.0.0`，仅本机开发可用 `VITE_HOST=127.0.0.1` 限制监听。

仅运行 API 不会消费生成队列。出现图片任务长期排队时，先检查 Worker 是否启动、连接配置是否一致，再检查管理员后台的通道和模型配置。

## 只读界面预览

不连接真实模型、不写入业务数据库的演示模式：

```bash
npm --prefix backend run build
node scripts/preview-dev.cjs
```

前提为已安装前后端依赖、生成 Prisma Client 并完成后端构建，因为附件预览会复用 `backend/dist` 中的解析器。访问脚本输出的 `http://127.0.0.1:5180/workspace?preview=1`；演示 API 默认 4319，网页默认 5180，可分别通过 `PREVIEW_API_PORT`、`PREVIEW_WEB_PORT` 修改。脚本使用样例会话、图片和回复，适合界面检查；它不能验证真实模型调用、队列、数据库权限或生成效果。

## 构建与验证

```bash
npm --prefix backend run build
npm --prefix frontend run build
npm --prefix backend test
npm --prefix frontend test
node --test maintenance/image-retention.test.cjs
```

后端 `build` 使用 TypeScript 输出至 `backend/dist`；前端 `build` 先检查 TypeScript，再由 Vite 输出至 `frontend/dist`。后端构建前应完成 `db:generate`。构建不等于已验证真实供应商连接。

后端单元测试直接读取进程环境变量（`API_CONFIG_ENCRYPTION_KEY`、数据库与 Redis 连接串等），不会自动加载根 `.env`。未导入时会出现一批与代码无关的失败，例如 `API_CONFIG_ENCRYPTION_KEY is required`。运行前先把 `.env` 导入当前 shell：

```bash
set -a && . ./.env && set +a && npm --prefix backend test
```

```powershell
Get-Content .env | Where-Object { $_ -match '^\s*[^#][^=]*=' } | ForEach-Object {
  $name, $value = $_ -split '=', 2
  Set-Item -Path "env:$($name.Trim())" -Value $value.Trim()
}
npm --prefix backend test
```

前端测试不依赖这些密钥。

后端另有隔离的基础业务集成测试：

```bash
npm --prefix backend run test:foundation
```

该命令从当前 schema 生成临时 SQLite 测试库，验证选定基础业务与 HTTP 路由，不读取 `.env`。这是一种测试夹具，不能用来推断生产数据库支持 SQLite。Windows PowerShell 脚本测试在非 Windows 平台会跳过；真实 PostgreSQL 迁移验证由 `.github/workflows/quality.yml` 的独立服务执行。

`.github/workflows/quality.yml` 对前后端分别执行依赖安装、构建和单元测试，并含迁移与安全扫描步骤。安全检查使用 Gitleaks 与 Semgrep CE，报告保存为私有仓库 Actions artifact，不依赖 Code Scanning；详见 [安全检查](SECURITY_CHECKS.md)。

## 生产运行

推荐使用根 `compose.yaml`：一次性 `migrate` 服务成功后启动 `app` 和 `worker`，两者共享媒体数据卷。完整配置、备份、反向代理和升级流程见 [DOCKER_DEPLOY.md](DOCKER_DEPLOY.md) 与 [../UBUNTU_DEPLOY.md](../UBUNTU_DEPLOY.md)。

手工运行构建产物时，API 为 `npm --prefix backend start`，Worker 为 `npm --prefix backend run worker`。需自行应用迁移、配置持久目录与进程管理。`scripts/start.sh` 是已有进程管理环境的 API 启动脚本，包含特定路径假设，不能替代完整应用与 Worker 的部署步骤。

## 常见问题

| 现象 | 排查方向 |
| --- | --- |
| 启动提示加密密钥无效 | `API_CONFIG_ENCRYPTION_KEY` 必填且至少 32 字符，检查是否从正确工作目录加载 `backend/.env` |
| Prisma 无法连接 | 检查数据库服务、宿主机映射端口、账号密码、库名及迁移；密码含 URL 特殊字符时应编码 |
| API 启动失败或健康检查返回 503 | 检查 PostgreSQL、Redis、迁移与 Worker 状态；健康检查会反映依赖状态 |
| 前端请求 502/连接拒绝 | 检查 API 端口与 Vite 代理目标，修改环境变量后重启前端 |
| 已填 Key 却无可用图片模型 | 先在后台创建/启用通道和模型，检查模型能力及默认路由；模板通用 Key 字段不等于通道配置 |
| 附件无法读取 | `CHAT_ATTACHMENT_DIR` 必须为 API 可读写的私有目录，不能放到公开图片目录内；Docker 还需挂载持久数据 |

## 源码入口

- `frontend/src/App.tsx`：当前页面路由与权限入口。
- `frontend/vite.config.ts`：开发代理、端口和构建配置。
- `backend/src/server.ts`、`backend/src/worker.ts`：API 与 Worker 的启动和关闭流程。
- `backend/src/config/environment.ts`：环境校验；`backend/src/utils/seed.ts`：默认配置与引导账号。
- `backend/prisma/schema.prisma`、`backend/prisma/migrations/`：数据模型与 PostgreSQL 迁移。

## 工作台参考图恢复与高清原图

- `POST /api/generate/references` 暂存参考图，单张上限 10 MiB。识别时对超过 5 MiB 的首图或 GIF 单独制作静态预览，正式生成仍使用上传的图片。草稿按账号保存图片数量及已取得的暂存编号，不在本地存储中写入参考图字节。刷新后点击恢复，前端通过 `GET /api/generate/references/:id` 读取当前用户有效期内的素材。读取不延长 24 小时的暂存期限。任何一张取回失败时都不自动替换当前选择。
- 选图后可点“暂存 24h”，上传到本人账号并保存编号，不发起生成。未暂存也未提交就刷新时无法恢复原始文件。需要重新添加参考图或明确切换到文生图。旧版已丢失参考图数量的草稿无法追溯。提交时中断的任务只用原幂等键查单，不因刷新自动重发。
- `POST /api/generate` 可传布尔值 `keepMaster`，默认关闭。启用时 Worker 在常规成品之外尝试保存像素总数更大的上游静态原图。选项只在本地存储环节生效，不传给供应商。GIF、蒙版编辑、原图直存和对话回合不另存副本。
- 成功保存时，任务状态及本人画廊条目包含 `masterAvailable: true`。凭登录身份请求 `GET /api/generate/:id/master` 下载。标准图公开或持有分享链接均不授予原图权限。两种私有下载响应都禁止缓存。
- 原图是当前生成尝试对应的私有文件，可能含成品裁掉的区域及文件元数据。它与作品同步清理，计入媒体清理估算。写入后可用空间将不足 1 GiB 时跳过额外保存。写入失败时保留标准成品。存储增长取决于勾选频率、原图体积和作品保留时间。
- 发布前验证新旧草稿恢复、多图顺序、本人和其他账号的访问差异、普通下载尺寸、清理及失败回退。无需更改数据库或额外的环境变量。
