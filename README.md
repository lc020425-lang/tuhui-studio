<div align="center">

# 图绘 · TUHUI Studio

**开源自部署 AI 多模态视觉与视频创作工作台**

*Open-Source Self-Hosted AI Image, Video & Creative Studio for Creators and Teams*

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22-339933?logo=node.js&logoColor=white)](Dockerfile)
[![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)](frontend/package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)](backend/package.json)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](compose.yaml)

[快速部署](#-快速部署docker-compose) · [核心能力](#-核心能力) · [系统架构](#-系统架构) · [配置说明](#-核心配置) · [本地开发](#-本地开发) · [贡献指南](CONTRIBUTING.md)

</div>

---

**图绘 TUHUI Studio** 是一个开箱即用、可完全私有化部署的 AI 多模态创作平台，将 **Gemini 原生生图**、**GPT 电商视觉工坊**、**多引擎 AI 视频生成**、**局部蒙版精修**、**模特设计**、**灵感白板**、**多模态 AI 助手**、**作品画廊** 与 **团队配额管理后台** 整合在一个统一的现代工作空间中。

支持 **个人版**（`APP_EDITION=personal`，单人私有创作空间）与 **团队版**（`APP_EDITION=team`，成员审批、细粒度权限、每日配额与渠道统一治理）一键切换。

---

## 核心能力

| 创作工坊 / 模块 | 核心特性 | 路由 |
| --- | --- | --- |
| **GPT 电商工坊** | 电商主图/场景图批量出图、最多 16 张参考图、输出格式/背景/保真度控制、AI 需求识别、创作 Skill、历史批次与跨工坊一键流转 | `/workspace` |
| **Gemini 创意工坊** | 原生对接 Gemini 图像协议（Nano Banana 2.1 / Gemini 3 Pro / Gemini 3.1 Flash）、最多 14 张带角色标签参考图、多轮对话精修与分支回溯、1K/2K/4K 无损原图、14 种含 4:1/8:1 超宽画幅、深度思考与 Google Search 联网参考 | `/gemini-studio` |
| **AI 视频工坊** | 统一适配 OpenAI Video、Grok Video、Gemini Omni Video、Agnes Video 协议，支持文生视频、图生视频、首尾帧、多图参考、视频续写/编辑，最高支持 4K 与内置分镜导演脚本 | `/video` |
| **蒙版改图** | 浏览器内精细画笔涂抹遮罩、撤销/重做、透明遮罩服务端引导合成、改图对比与迭代历史 | `/mask-edit` |
| **模特设计** | 电商模特与服装造型生成、自有素材库管理与跨工坊资产流转 | `/model-design` |
| **无限画布 / 灵感白板** | 内置「图绘灵感白板」支持画廊素材导入、便利贴分镜与一键送入首尾帧视频；同时支持嵌入外部画布 URL（按需懒加载） | `/canvas` |
| **AI 助手** | 多会话流式对话、支持 OpenAI / Gemini / Anthropic 协议、文档与图片附件解析（PDF/DOCX/TXT/图片）、联网搜索、团队 Skill 与文生图联动 | `/agent` |
| **作品画廊** | 按用户文件夹/渠道/模型/日期/标签组合筛选、图组管理、收藏、原图与批量打包下载、跨工坊中转托盘 | `/gallery` |
| **图片压缩** | 浏览器本地批量压缩与格式转换（WebP / JPEG / PNG），零服务器上传开销 | `/image-compress` |
| **管理后台** | 渠道与模型目录治理（单渠道故障自动隔离）、成员审批与每日配额、消耗看板与模型趋势、全局/渠道出站代理（HTTP/SOCKS5）、结构化日志与版本更新 | `/admin/dashboard` |

> 生成与对话能力需在管理后台配置上游模型提供商的 API Key；具体参数与上限由所选模型协议决定。详见[功能与边界](docs/FEATURES.md)。

---

## 技术栈与系统架构

| 层次 | 技术选型 |
| --- | --- |
| **前端** | React 18、TypeScript 5、Vite 6、Tailwind CSS、Framer Motion、Zustand、React Router 7 |
| **后端** | Node.js 22、Express、TypeScript、Prisma 5、Winston、Sharp、Python 3 图像适配 |
| **数据与异步队列** | PostgreSQL 16、Redis 7、BullMQ、独立 `worker` 进程 |
| **工程与安全** | Docker 多阶段构建、GitHub Actions（质量门禁 + 多架构镜像 + SBOM + Cosign）、Gitleaks、Semgrep CE |

- **解耦架构**：`app`（HTTP API + 静态前端 + Agent SSE）与 `worker`（BullMQ 生图消费与媒体落盘）共享 PostgreSQL、Redis 与持久化媒体卷；启动前由一次性 `migrate` 服务执行 Prisma 迁移门禁。
- **高可靠设计**：幂等键防重复计费、失败自动额度补偿、单渠道坏配置隔离告警不拖垮全局目录、SSRF 防护与出站代理全链路支持。详见[架构文档](docs/ARCHITECTURE.md)。

---

## 快速部署（Docker Compose）

环境要求：Docker Engine / Docker Desktop（Linux 容器）与 Docker Compose v2。

### 1. 克隆仓库并准备环境变量

```bash
git clone --branch main https://github.com/lc020425-lang/tuhui-studio.git
cd tuhui-studio
cp .env.example .env
```

编辑 `.env`，至少填写以下 4 项独立随机凭据（可用 `openssl rand -hex 32` 生成）：

| 环境变量 | 说明 |
| --- | --- |
| `POSTGRES_PASSWORD` | PostgreSQL 独立随机密码（至少 16 字符） |
| `JWT_SECRET` | 会话签名密钥（至少 32 字符） |
| `API_CONFIG_ENCRYPTION_KEY` | 渠道 API Key / 代理密码加密密钥（至少 32 字符，**备份时务必妥善保管**） |
| `ADMIN_PASSWORD` | 管理员登录密码（12–72 UTF-8 字节） |

> Ubuntu 24.04 服务器也可直接运行 `./deploy-ubuntu.sh` 自动生成安全 `.env` 并启动服务，详见 [UBUNTU_DEPLOY.md](UBUNTU_DEPLOY.md)。

### 2. 一键构建并启动

```bash
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 240
docker compose ps
```

### 3. 验证服务健康

```bash
# 容器内 loopback 健康探针（宿主机匿名请求按安全策略返回 401）
docker compose exec -T app node -e "fetch('http://127.0.0.1:3001/api/health').then(async r => { console.log(r.status, await r.text()); if (!r.ok) process.exitCode = 1; }).catch(() => process.exit(1))"
docker compose exec -T worker node dist/scripts/worker-health.js
```

启动完成后访问 `http://127.0.0.1:3001`，使用 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 登录，进入 `/admin/dashboard` 配置图片/视频/对话模型渠道即可开始创作。公网部署请配合 Nginx / Caddy HTTPS 反向代理并设置 `PUBLIC_APP_URL` 与 `TRUST_PROXY=1`。

---

## 核心配置

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_EDITION` | `team` | `team`（团队版，含成员/审批/配额）或 `personal`（个人版，仅允许 `ADMIN_USERNAME` 登录） |
| `TEAM_NAME` | 空 | 团队版下显示的自定义团队名称 |
| `REGISTER_EMAIL_DOMAIN` | 空 | 可选：限制自助注册的企业邮箱后缀（如 `@example.com`）；留空时允许任意标准邮箱提交注册申请（均需管理员审核并分配额度后方可使用） |
| `APP_TIMEZONE` | `Asia/Shanghai` | 每日配额与统计日界线时区 |
| `APP_BIND_HOST` | `127.0.0.1` | 宿主机监听地址，默认仅绑定回环供反代转发 |
| `UPDATE_GITHUB_REPOSITORY` | `lc020425-lang/tuhui-studio` | 版本检查与更新器跟踪的 GitHub 仓库 |

完整变量清单与反代/备份说明见 [配置说明](docs/CONFIGURATION.md) 与 [运维指南](docs/OPERATIONS.md)。

---

## 本地开发

推荐 **Node.js 22**（后端最低 `20.19.0`），并提前准备本地 PostgreSQL 16 与 Redis 7：

```bash
npm --prefix backend ci
npm --prefix frontend ci
npm --prefix backend run db:generate
npm --prefix backend run db:migrate:deploy
```

分终端启动 API、Worker 与前端开发服务：

```bash
npm --prefix backend run dev
npm --prefix backend run worker:dev
npm --prefix frontend run dev
```

前端开发服务器默认监听 `http://127.0.0.1:5173`，自动代理后端 `3001`。详细开发与只读预览模式参见 [开发指南](docs/DEVELOPMENT.md)。

---

## 质量校验与测试

```bash
# 后端：Schema 校验、编译、0 警告 ESLint、全量单元测试
npm --prefix backend run build
npx --prefix backend eslint src tests --max-warnings 0
npm --prefix backend test

# 前端：0 警告 ESLint、编译、全量单元测试
npx --prefix frontend eslint . --max-warnings 0
npm --prefix frontend run build
npm --prefix frontend test

# 独立维护脚本与安全检查
node --test maintenance/image-retention.test.cjs
```

安全扫描（Gitleaks + Semgrep CE）说明见 [安全检查](docs/SECURITY_CHECKS.md) 与 [安全策略](SECURITY.md)。

---

## 文档导航

- [文档中心](docs/README.md) · [功能与边界](docs/FEATURES.md) · [系统架构](docs/ARCHITECTURE.md)
- [配置说明](docs/CONFIGURATION.md) · [Docker 部署](docs/DOCKER_DEPLOY.md) · [个人版与团队版](docs/PERSONAL_TEAM.md)
- [运维指南](docs/OPERATIONS.md) · [版本更新与回退](docs/VERSION_UPDATES.md) · [变更记录](CHANGELOG.md)
- [贡献指南](CONTRIBUTING.md) · [行为准则](CODE_OF_CONDUCT.md) · [安全策略](SECURITY.md)

---

## 开源许可与第三方素材声明

- 本项目自身全部源代码采用 **[MIT License](LICENSE)** 开源。
- 第三方依赖库、字体与随库附带的角色动画素材遵循各自原始许可声明；**特别提示：`frontend/public/dafeiyu/pet/` 下的大肥鱼角色动画与海报沿用上游个人非商业声明，商业或盈利场景部署前请取得权利人许可或替换为自有素材**。完整声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
