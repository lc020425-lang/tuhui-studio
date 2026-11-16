# 图绘 TUHUI · 配置说明

以仓库当前 `.env.example`、`backend/.env.example` 和源码为准。模板中的值仅用于说明格式，不是生产凭据。站点品牌、通道、模型、配额等业务配置还保存在数据库中，不能只靠环境变量完成全部初始化。

## 配置加载范围

| 位置 | 读取者 | 用途 |
| --- | --- | --- |
| 根 `.env` | Docker Compose / Ubuntu 部署脚本 | 镜像、映射端口、数据卷、数据库凭据及传入容器的环境变量 |
| `backend/.env` | 在 backend 目录运行的 Node / Prisma 命令 | 本地 API、Worker、迁移与 seed |
| 前端 Vite 环境与 `backend/.env` 中的端口 | `frontend/vite.config.ts` | 本地代理和端口；不应保存供应商密钥 |
| PostgreSQL 中的配置表 | API / Worker / 管理后台 | 模型通道、API Key、站点配置、并发额度、账号权限等 |

根 `.env` 不会自动变成本地后端的 `.env`。Docker 通过 `compose.yaml` 的环境白名单注入配置；只在根 `.env` 添加一个未被 Compose 引用的自定义变量，不会使它自动进入容器。操作系统已有环境变量也会影响实际值。

## 必填凭据与依赖连接

| 变量 | 说明 |
| --- | --- |
| `JWT_SECRET` | 会话签名密钥；生产要求至少 32 字符且不能为内置默认值。建议与加密密钥分别随机生成 |
| `API_CONFIG_ENCRYPTION_KEY` | 数据库中 API Key 等敏感配置的加密密钥；开发和生产均要求非默认且至少 32 字符。更换前需规划既有加密数据的读取与迁移 |
| `ADMIN_USERNAME` | 引导管理员用户名，默认 `admin` |
| `ADMIN_PASSWORD` | 引导管理员密码；生产要求非默认、至少 12 字符且最多 72 个 UTF-8 字节。启动会同步引导管理员凭据，并非只在第一次运行时读取 |
| `DATABASE_URL` | 本地后端与 Prisma 的 PostgreSQL URL；Docker 内由 Compose 根据 `POSTGRES_*` 构造 |
| `REDIS_URL` | 本地 API/Worker 的 Redis 连接地址，默认 `redis://127.0.0.1:6379`；Docker 内为 `redis://redis:6379` |
| `POSTGRES_USER` / `POSTGRES_DB` | 根 Compose 的数据库用户与库名，均默认 `ai_drawing` |
| `POSTGRES_PASSWORD` | 根 Compose 必填；应使用随机强密码。数据库已初始化后，仅修改 `.env` 不会自动修改数据库内部密码 |

本地连接示例为 `postgresql://ai_drawing:<已编码的密码>@127.0.0.1:5432/ai_drawing?schema=public`。示例占位符必须替换，不能原样运行。建议开发环境与线上使用独立数据库、Redis 和密钥。

## 个人版与团队版

| 变量 | 说明 |
| --- | --- |
| `APP_EDITION` | `personal` 或 `team`；缺省 `team` 兼容已有安装。个人版仅允许 `ADMIN_USERNAME` 对应拥有者登录和调用接口；非法值阻止启动 |
| `TEAM_NAME` | 可选团队展示名，缺省“我的团队”；个人版不展示团队名称，不影响账号或作品归属 |

根 Compose 将这两项同时传入 API、Worker 和迁移服务。配置更改需重建 API 与 Worker；个人/团队模式在后台只读展示。已有更新器接入需按封存配置变更流程执行，完整说明见[个人版与团队版](PERSONAL_TEAM.md)。

## 访问地址与代理

| 变量 | 默认或作用 |
| --- | --- |
| `BACKEND_HOST` / `PORT` | 本地 API 默认 `127.0.0.1:3001`；容器内部监听 `0.0.0.0:3001` |
| `FRONTEND_PORT` | 开发默认 5173；Docker 为对外应用端口，供网络入口信息使用 |
| `APP_BIND_HOST` / `APP_PORT` | 根 Compose 的宿主机映射，默认 `127.0.0.1:3001` |
| `PUBLIC_APP_URL` | 可选的对外 HTTP(S) 基础地址，例如 `https://draw.example.com`；不填会使用网络入口检测逻辑，不接受通配监听地址、认证信息、查询或片段 |
| `CORS_ORIGINS` | 允许跨域的精确 origin 列表，用英文逗号分隔，例如 `https://draw.example.com`；不能包含路径或 `*` |
| `TRUST_PROXY` | 客户端 IP/代理信任策略。根模板默认 `false`，本地模板为 `loopback`。可设可信跳数、代理别名或 IP/CIDR 列表 |
| `APP_TIMEZONE` | 根 Compose 中转换为容器 `TZ`，默认 `Asia/Shanghai`；影响业务日期、额度及统计分界 |
| `JWT_EXPIRES_IN` | JWT 表面有效期，默认 `3d`；服务端同时强制登录会话最多持续 3 天 |

单层宿主机反向代理常用组合：`APP_BIND_HOST=127.0.0.1`、`PUBLIC_APP_URL=https://你的域名`、`TRUST_PROXY=1`。可信跳数必须匹配实际链路；直接暴露端口时使用 `TRUST_PROXY=false` 并按部署环境配置访问边界。前端开发地址与生产对外地址应分别设置，不要把 `0.0.0.0` 当作用户访问 URL。

## 媒体、附件与日志

| 变量 | 本地 / Docker |
| --- | --- |
| `UPLOAD_DIR` | 本地模板 `./uploads` / Docker `/data/uploads`，保存图片文件 |
| `VIDEO_UPLOAD_DIR` | 本地模板 `./videos` / Docker `/data/videos` |
| `CHAT_ATTACHMENT_DIR` | 默认取当前图片存储目录的同级 `chat-attachments`；Docker 通常为 `/data/chat-attachments`，应为私有目录 |
| `LOG_DIR` / `LOG_TO_FILES` | 本地模板 `./logs` / Docker `/data/logs`；文件日志开关默认 `false` |
| `MAX_IMAGE_BYTES` | 默认 20 MiB，即 `20971520` 字节 |
| `MAX_VIDEO_BYTES` | 默认 512 MiB，即 `536870912` 字节 |
| `APP_DATA_VOLUME` | 根 Compose 的媒体/附件/日志数据卷名，默认 `ai-drawing-platform-data` |
| `POSTGRES_DATA_VOLUME` / `REDIS_DATA_VOLUME` | 数据库和队列独立持久卷名 |

管理员可在数据库配置中设置图片与视频存储目录，启动时它们可覆盖环境变量对应目录。API 与 Worker 必须能访问同一份图片数据；跨主机部署要自行配置共享存储。附件目录不能放进公开 `UPLOAD_DIR`，其读取通过鉴权接口完成。

根 Compose 默认已挂载 `/data`，因此默认附件路径会随同持久化。若要自定义容器 `CHAT_ATTACHMENT_DIR`，需同时在 Compose 的环境中显式传入变量并挂载相应目录。

## 模型与通道配置

首次启动后进入 `/admin/dashboard`，配置并启用图片通道、模型和语言模型。图片生成用的 API Key、base URL、协议和模型能力保存在数据库中；Agent 的文本/多模态模型还需要相应的站点配置。

内置图片提供商包括 AICAT、豆包、Gemini、Grok 和 OpenAI；另有自定义兼容通道。实际可用模型由你的供应商和后台配置决定，源码中的示例模型名不保证外部服务当前可用。

| 环境变量 | 当前实现中的作用 |
| --- | --- |
| `AICAT_API_KEY` | 若非空，覆盖 AICAT 通道中存储的 API Key；仍需通道与模型配置 |
| `AICAT_PYTHON_EXECUTABLE` | AICAT 图片引擎所用 Python 可执行文件，Docker 为 `/usr/bin/python3` |
| `AICAT_JOB_ROOT` | AICAT 临时任务目录，Docker 为 `/tmp/ai-drawing-platform-aicat-jobs` |
| `AICAT_IMAGE_TIMEOUT_SECONDS` | AICAT 请求超时配置，模板为 600 秒 |
| `IMAGE_REQUEST_TIMEOUT_SECONDS` | Gemini/自定义兼容图片请求超时，默认 600 秒，有效范围 30–3600 秒 |
| `OPENAI_API_KEY` / `GEMINI_API_KEY` / `STABILITY_API_KEY` | 模板保留字段；当前图片提供商注册逻辑不会用它们自动配置通道，请通过后台保存对应通道密钥 |

图片请求超时后不会仅因超时自动重复发送同一供应商请求，以降低重复生成和重复计费风险。检查失败任务后，再决定是否手动重试。

## 额度与并发

管理员登录接口的 `LOGIN_RATE_LIMIT` 默认每 15 分钟 5 次，`GENERATE_RATE_LIMIT` 默认每小时 20 次；后台站点配置可覆盖这两项实际限流值。统一用户登录接口另有限制，每 15 分钟 10 次。它们是请求频率限制，不等于每日生成配额。

每日用户额度、站点额度与全局 AI 并发在管理员后台管理。`max_ai_concurrency` 默认初始化为 4；图片队列的全局并发通过 Redis 协调多个 Worker，文本/视觉 AI 的部分并发槽仍按 API 进程管理。修改并发或网络代理后 Worker 会订阅变更并周期刷新配置。

## 初次配置核对顺序

管理员 GitHub 版本检测另使用 `UPDATE_GITHUB_REPOSITORY`、`UPDATE_GITHUB_TOKEN_FILE`（或 `UPDATE_GITHUB_TOKEN`）。启用宿主更新器时，API 与 Worker 还需挂载共用运行目录，配置 `UPDATE_SOCKET_PATH`、`UPDATE_TOKEN_FILE` 和 `UPDATE_MAINTENANCE_FILE`。这些变量由可选 Compose 覆盖显式传入，详细权限、路径与首次安装步骤见[版本管理](VERSION_UPDATES.md)。

1. 先准备 PostgreSQL、Redis 和独立密钥，应用全部已提交迁移。
2. 启动 API、Worker 和前端，使用配置的管理员账号登录。
3. 在后台启用图片通道并填写协议、base URL、Key、模型及能力；按需要配置 Agent 文本/多模态模型。
4. 创建业务用户、分配功能权限和每日配额，执行一次小规模真实生成。
5. 确认图片可读取、任务能完成、附件能访问，然后配置域名、HTTPS、备份和监控。

详细命令见 [DEVELOPMENT.md](DEVELOPMENT.md)，生产部署与备份见 [DOCKER_DEPLOY.md](DOCKER_DEPLOY.md)。
