# 部署与运维

当前入口为根 `Dockerfile` 和 `compose.yaml`。旧仓库的 SQLite 更新器、Release 部署包及旧 `v1.0.0` 安装流程不适用于本次源码，不能直接将旧库接入当前 PostgreSQL schema。

## 全新部署与健康检查

按[首页](../README.md)填写根 `.env` 并构建。五个服务为 `postgres`、`redis`、一次性 `migrate`、`app`、`worker`；应用等待迁移成功后启动。API 与 Worker 使用同一镜像和媒体卷。

默认仅绑定宿主机回环地址，应用 `3001`、PostgreSQL `5432`、Redis `6379`。远程可先用 `ssh -L 3001:127.0.0.1:3001 user@server`。公网用 Nginx/Caddy 处理 HTTPS 并代理到应用，设置 `PUBLIC_APP_URL`；确认代理链后再设 `TRUST_PROXY`，细节见[配置](CONFIGURATION.md)。

`deploy-ubuntu.sh` 是保留的便捷脚本，会生成配置并尝试宿主机匿名健康请求；该请求可能因访问策略返回 401。首次部署优先使用首页的手动 Compose 流程和容器内探针。脚本输出初始密码，应在受控终端运行。

```bash
docker compose ps
docker compose logs --tail=80 migrate app worker
docker compose exec -T app node -e "fetch('http://127.0.0.1:3001/api/health').then(async r => { console.log(r.status, await r.text()); if (!r.ok) process.exitCode = 1; }).catch(() => process.exit(1))"
docker compose exec -T worker node dist/scripts/worker-health.js
```

首次验收依次检查迁移、登录、模型配置、权限、单条图片任务、结果读取和 Worker 心跳。视频、Agent 工具及附件下载分别验收。

## 持久化与备份

| 对象 | 默认位置 | 内容 |
| --- | --- | --- |
| PostgreSQL | `ai-drawing-platform-postgres` 卷 | 用户、配置、任务、历史 |
| Redis | `ai-drawing-platform-redis` 卷 | 队列与运行协调 |
| 媒体与附件 | `ai-drawing-platform-data` 卷挂载 `/data` | 图片、视频、私有聊天附件、可选日志 |
| 环境 | 宿主机根 `.env` | 登录、数据库与配置加密密钥 |
| 源码与镜像 | 对应提交、镜像摘要 | 恢复时匹配运行版本 |

先停止新任务、排空队列，再停止 app / worker 写入并备份数据库、Redis、媒体及环境。备份存放于源码之外的私有位置，保留 `API_CONFIG_ENCRYPTION_KEY`，否则会影响配置恢复。

数据库使用 `pg_dump -Fc`，先在容器内写二进制文件，再复制到宿主机，避免旧 PowerShell 文本重定向破坏备份。详细示例见[Docker 备份说明](DOCKER_DEPLOY.md)。恢复演练使用独立数据库与媒体卷，核验记录、媒体和配置解密；只查看 dump 目录不足以证明可恢复。

重启使用 `docker compose restart`。**不要用 `docker compose down -v` 更新或排障**，该参数会删除持久化卷。

## 升级与回滚

管理员面板的 GitHub 检测、异步更新和上一版本回退使用独立宿主更新器，安装及限制见[版本管理](VERSION_UPDATES.md)。自动操作只支持数据代次和迁移清单一致的镜像；数据库结构变化仍按以下运维流程单独处理。回退保留当前数据，不自动恢复旧数据库备份。

1. 保留现有源码提交、镜像摘要与配置，确认备份可恢复。
2. 独立环境完成构建、测试和迁移验证。
3. 停止新任务，排空图片和 Agent 任务，确认上游已结束生成。
4. 构建新镜像，确认迁移兼容后更新 API 与 Worker。
5. 检查迁移、健康、心跳、登录、私有媒体与单条生成。

```bash
docker compose build app
# 完成备份、排空及兼容性确认后继续
docker compose up -d --no-build --wait --wait-timeout 240
docker compose ps
```

保留迁移门禁，不使用 `--no-deps` 绕过。单副本切换可能短暂停机；若旧代码无法读取新 schema，不能只回退镜像，应在独立库/卷恢复已验证备份后切换。

**旧 SQLite 实例需单独设计数据迁移，本次只导入源码与文档。**

## 删除有关联资料的用户

在管理后台账户页点击删除。无项目/方案关联时按确认直接删除；有关联时会打开移交弹窗，显示项目与方案数量，管理员须主动选择其他活跃账号并点击“移交并删除”。候选支持用户名搜索；没有接收账号时，先新增或启用其他账号再刷新候选。

移交包含归档记录及拥有者、创建者引用，项目和方案本身保留。接收账号在操作期间被停用或删除时，服务端会拒绝并回滚，重新搜索选择即可。本次修复不需要新增数据库迁移，但需要将对应版本的前端与后端一起部署。

账号删除成功后，图片生成记录保留，视频记录和会话按原有规则删除。若提示“账号已删除，遗留资源清理待完成”，使用“重试清理”处理原用户 ID，不要重新创建同名用户代替清理。

## 故障排查

| 现象 | 先检查 |
| --- | --- |
| Compose 缺少变量 | 根 `.env` 四项必填变量；使用 `config --quiet` 避免输出完整密码 |
| 服务启动失败 | PostgreSQL/Redis、迁移退出码、密钥长度和已有密文是否可解密 |
| 宿主机 health 返回 401 | 容器内探针、来源和代理设置 |
| 任务一直等待 | Worker 心跳、Redis、通道启用状态、额度 |
| 页面正常但不能生图 | 后台模型配置，通用 API Key 示例变量不自动创建通道 |
| 媒体或附件缺失 | 共享卷、存储目录与资源所属账号 |
| 本地前端请求失败 | Vite `BACKEND_PORT` 与后端端口是否相同，区分权限错误与代理错误 |

提交日志前删除密码、Token、私有媒体链接和用户附件内容。
