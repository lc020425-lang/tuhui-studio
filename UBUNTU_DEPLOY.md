# Ubuntu 24.04 部署包

这是 Docker Compose 生产部署方式。`app` 容器包含 Node.js、编译后的前端、后端、Prisma migration 和 Python 3，
`worker` 容器消费生成队列；PostgreSQL、Redis、上传图片、视频和日志分别保存在 Docker 数据卷中。

## 服务器准备

Ubuntu 24.04 需要安装 Docker Engine、Docker Compose plugin 和 `curl`、`openssl`。确认：

```bash
docker --version
docker compose version
```

当前用户如果不能执行 Docker，请将用户加入 `docker` 组后重新登录，或使用有权限的部署账号。

## 解压并启动

```bash
tar -xzf ai-drawing-platform-ubuntu.tar.gz
cd ai-drawing-platform
chmod +x deploy-ubuntu.sh
./deploy-ubuntu.sh
```

首次运行会生成 `.env`、JWT 密钥、API Key 加密密钥、PostgreSQL 密码和随机管理员密码，并在命令行显示管理员密码。请立即保存该密码。默认通过宿主机 `http://127.0.0.1:3001` 或 SSH 隧道访问，公网访问请配置 HTTPS 反向代理，管理员入口为 `/admin/login`。

如果已经有 `.env`，脚本不会覆盖它。部署前应至少确认：

```dotenv
JWT_SECRET=<至少32字符的随机值>
API_CONFIG_ENCRYPTION_KEY=<至少32字符的随机值>
ADMIN_PASSWORD=<12-72字符的强密码>
POSTGRES_PASSWORD=<至少16字符的随机值>
```

API 提供商密钥可在管理员后台配置，也可以写入 `.env` 后执行 `docker compose up -d`。

## 日常运维

```bash
docker compose ps
docker compose logs -f app
docker compose restart
docker compose up -d --build --wait --wait-timeout 180
```

应用数据位于 `ai-drawing-platform-data`（媒体/日志）、`ai-drawing-platform-postgres`（数据库）和 `ai-drawing-platform-redis`（队列）三个 Docker volume。
备份和反向代理（Nginx/Caddy/HTTPS）说明见 `docs/DOCKER_DEPLOY.md`。不要执行 `docker compose down -v`，否则会删除数据库和全部生成媒体。

## 防火墙和反向代理

默认 `APP_BIND_HOST=127.0.0.1`，仅允许宿主机访问应用端口。让宿主机 Nginx/Caddy 监听 80/443 并代理到 `127.0.0.1:3001`。使用 HTTPS 域名时，在 `.env` 设置 `PUBLIC_APP_URL=https://你的域名`，并在单层可信反代场景下设置 `TRUST_PROXY=1`。若在受控网络中直接访问，显式改为 `APP_BIND_HOST=0.0.0.0`，保持 `TRUST_PROXY=false` 并限制防火墙来源。
