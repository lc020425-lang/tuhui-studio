# 图绘 TUHUI · AI 电商视觉创作平台

**TUHUI Commerce Studio** 是面向个人创作者与小团队的电商视觉自部署 Web 应用，将对话生图、商品创作、AI 助手、蒙版改图、视频生成和素材管理集中在一个工作空间。

项目中文名为 **图绘**，英文品牌为 **TUHUI**。名称沿用源码已有品牌与图标；仓库继续使用 `ai-drawing-platform`，部署镜像、数据卷和包名保留原标识，兼容已有环境。

> 本分支以 2026-10-26 上传的完整源码归档为基线，采用 **PostgreSQL + Redis + 独立 Worker**，与仓库旧版 SQLite 部署不同。本文描述代码现状，不代表本次已完成生产部署或真实模型验收。旧 `v1.0.0` 标签不对应本次导入。

## 核心能力

| 模块 | 当前能力 | 页面 |
| --- | --- | --- |
| 商品出图 | 对话生图、商品创作、参考图、输出参数、任务历史 | `/workspace` |
| AI 助手 | 多会话、流式回复、团队 Skill、工具调用、附件与文件空间 | `/agent` |
| 蒙版改图 | 上传图片、绘制蒙版、提交局部修改任务 | `/mask-edit` |
| 视频创作 | 配置模型后提交与查询视频任务 | `/video` |
| 画廊 | 生成结果、分组、标签、收藏与下载 | `/gallery` |
| 图片压缩 | 浏览器内批量压缩与下载 | `/image-compress` |
| 大肥鱼 | 悬浮聊天、附件交互与页面使用引导 | 用户工作区悬浮组件 |
| 管理后台 | 成员、权限、配额、模型通道、日志、运行配置与版本管理 | `/admin/dashboard` |

生成和聊天需要配置可用的上游模型服务；参数与能力受具体通道支持限制。旧 `/image-chat` 连续改图接口已停用，旧画布等路径会跳转，详见[功能与边界](docs/FEATURES.md)。

## 技术组成

| 层次 | 技术 |
| --- | --- |
| 前端 | React 18、TypeScript、Vite、Tailwind CSS、Ant Design、Zustand |
| 后端 | Node.js、Express、TypeScript、Prisma 5 |
| 数据与任务 | PostgreSQL 16、Redis 7、BullMQ、独立图片任务 Worker |
| 模型与工具 | 服务端模型通道、OpenAI 兼容调用、Python 图片适配脚本 |
| 交付 | Docker 多阶段构建、Docker Compose、GitHub Actions |

HTTP API 与 Worker 共用数据库、Redis 和媒体目录；一次性 `migrate` 服务在启动前执行迁移。Agent 对话运行时由 API 进程管理，图片执行交给生成队列。详细流程见[架构](docs/ARCHITECTURE.md)。

## 快速部署

支持**个人版**与**单团队版**：`APP_EDITION=personal` 只允许站点拥有者使用；缺省 `team` 保留成员、权限和配额管理。模式、团队名称、共享边界与已有实例切换见[个人版与团队版](docs/PERSONAL_TEAM.md)。

需要 Docker Engine / Docker Desktop（Linux 容器）与 Docker Compose plugin。以下适用于**全新环境**，已有实例先读[运维指南](docs/OPERATIONS.md)。

```bash
git clone --branch main https://github.com/lc020425-lang/ai-drawing-platform.git
cd ai-drawing-platform
cp .env.example .env
```

编辑根 `.env`，至少填写四项。JWT 和配置加密密钥应分别生成；可分别运行 `openssl rand -hex 32`。

| 配置 | 要求 |
| --- | --- |
| `POSTGRES_PASSWORD` | 数据库独立随机密码 |
| `JWT_SECRET` | 至少 32 字符的随机密钥 |
| `API_CONFIG_ENCRYPTION_KEY` | 至少 32 字符的独立随机密钥，备份时必须保留 |
| `ADMIN_PASSWORD` | 至少 12 字符且不超过 72 个 UTF-8 字节 |

```bash
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 240
docker compose ps
docker compose exec -T app node -e "fetch('http://127.0.0.1:3001/api/health').then(async r => { console.log(r.status, await r.text()); if (!r.ok) process.exitCode = 1; }).catch(() => process.exit(1))"
docker compose exec -T worker node dist/scripts/worker-health.js
```

默认入口为 `http://127.0.0.1:3001`，使用 `ADMIN_USERNAME` / `ADMIN_PASSWORD` 登录，管理入口为 `/admin/dashboard`。远程服务器可先使用 SSH 隧道；公网使用 HTTPS 反向代理。宿主机匿名健康请求可能返回 401，上面的容器内探针用于检查服务状态。

登录后在后台配置模型提供商、模型和成员权限，再执行小规模生成验收。页面可访问不代表生成成功。通用 `OPENAI_API_KEY` 等示例变量不会自动创建后台通道，参见[配置说明](docs/CONFIGURATION.md)。

## 本地开发

推荐 Node.js 22；后端最低版本为 `20.19.0`。先按[开发指南](docs/DEVELOPMENT.md)准备 PostgreSQL、Redis 和 `backend/.env`，再运行：

```bash
npm --prefix backend ci
npm --prefix frontend ci
npm --prefix backend run db:generate
npm --prefix backend run db:migrate:deploy
```

分别在三个终端启动：

```bash
npm --prefix backend run dev
npm --prefix backend run worker:dev
npm --prefix frontend run dev
```

前端默认 `http://127.0.0.1:5173`，开发代理连接后端 `3001`。根目录没有 npm 工作区脚本，请使用以上 `--prefix` 命令。仅查看界面时可使用[只读演示预览](docs/DEVELOPMENT.md)，聊天结果为样例数据。

## 版本管理

管理员面板可检查本项目 GitHub 正式版本、查看更新说明和操作状态。安装独立宿主更新器后，可更新 API 与 Worker，并回退到兼容的上一版本；更新器仅自动切换迁移清单一致的镜像，保留当前业务数据。私有仓库凭据、首次接入和故障恢复见[版本更新与回退](docs/VERSION_UPDATES.md)。

本次发现并修复的账号隔离、视频额度/状态竞争、图片清理竞态等问题，以及尚未处理的具体事项，见[项目逻辑检查记录](docs/PROJECT_REVIEW.md)。

## 验证

```bash
npm --prefix backend run build
npm --prefix frontend run build
npm --prefix backend test
npm --prefix frontend test
node --test maintenance/image-retention.test.cjs
```

完整构建和测试需先安装依赖；迁移检查需独立测试库。安全检查使用 Gitleaks 与 Semgrep CE，说明和报告位置见[安全检查](docs/SECURITY_CHECKS.md)。已有质量与镜像工作流，是否成功以对应提交的 Actions 结果为准。镜像由版本标签或手动触发，本次导入不创建新版本标签。

## 目录与文档

| 路径 | 内容 |
| --- | --- |
| `backend/` | API、模型适配、Agent 运行时、队列、Prisma 与测试 |
| `frontend/` | 页面、状态管理、组件、静态资源与测试 |
| `docs/` | 项目、开发、架构、配置、运维及历史设计文档 |
| `docker/`、`deployment/` | 镜像入口与辅助部署配置 |
| `scripts/` | 开发预览、诊断及样例服务 |
| `maintenance/` | 图片保留清理脚本与测试，默认 Compose 未启用 |
| `compose.yaml`、`Dockerfile` | 当前源码构建与五服务部署入口 |

从[文档中心](docs/README.md)开始；另见[贡献指南](CONTRIBUTING.md)、[变更记录](CHANGELOG.md)及[原归档说明](PACKAGE_README.md)。

## 许可与素材

项目尚未指定覆盖自身全部代码的统一开源许可证。第三方代码、字体和角色素材分别遵循原声明。

**大肥鱼角色动画现有声明仅限个人非商业使用。商业部署前应取得权利人许可或替换动画与海报。** 详细来源见[第三方声明](THIRD_PARTY_NOTICES.md)。
