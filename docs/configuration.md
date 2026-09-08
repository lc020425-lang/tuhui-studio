# 配置、账号与数据位置

真实配置不进 Git，也不能复制到 Issue/PR。模板是字段说明，不含可用密码；优先使用初始化器或正式安装器生成独立秘密。

## 三类配置不能混用

| 场景 | 真实文件 | 公开参考 |
| --- | --- | --- |
| Windows 后端 | `backend/.env` | [backend/.env.example](../backend/.env.example) |
| Windows 前端 | `frontend/.env.local` | [frontend/.env.example](../frontend/.env.example) |
| 本地容器参考 | 根 `.env` | [根模板](../.env.example)，不是正式安装配置 |
| 正式 Docker 安装 | 安装目录的 `install.env`、`secrets/app.env` 等 | [部署指南](release/command-deployment.md) |

根 `.env` 的 APP_* 变量不会自动变成后端开发配置。前端 `VITE_` 字段面向浏览器，不能存模型 Key、JWT 签名密钥或 GitHub/GHCR 凭据。

## Windows 开发关键字段

以下是新初始化器的设置，不代表已有工作区正在使用这些路径或账号：

| 字段 | 用途/新环境设置 |
| --- | --- |
| `NODE_ENV` | `development` |
| `BACKEND_HOST` / `PORT` | `127.0.0.1` / `3001` |
| `FRONTEND_PORT` | `5173`，与前端及代理保持一致 |
| `DATABASE_URL` | 指向当前工作区 `.local/data/local-dev.db` 的绝对 SQLite file URL |
| `ADMIN_USERNAME` | 初始化器默认 `local-admin`；旧模板/旧机器可能不同 |
| `ADMIN_PASSWORD` | 独立随机生成；仅私下查看，不回显 |
| `JWT_SECRET` | 独立随机签名秘密，不能使用默认值 |
| `API_CONFIG_ENCRYPTION_KEY` | 已保存模型配置的加密密钥；不能随意重建 |
| `PUBLIC_APP_URL` | `http://127.0.0.1:5173` |
| `CORS_ORIGINS` / `TRUST_PROXY` | 明确本地来源 / `loopback`；不使用通配符解决问题 |
| `UPLOAD_DIR` / `VIDEO_UPLOAD_DIR` | 当前工作区独立的正式文件目录 |
| `LOG_DIR` / `LOG_TO_FILES` | 日志目录与文件输出开关 |

前端使用 `VITE_HOST`、`FRONTEND_PORT`、`BACKEND_PORT`、`VITE_ALLOWED_HOSTS`。根启动器管理回环环境；直接绕过启动器时不能假设这些保护仍有效。

## 正式安装目录

默认 `/opt/ai-drawing-platform/app`，但实际路径必须经目标检查后确认：

```text
app/
├── deploy.sh
├── compose.yaml
├── install.env
├── secrets/
│   ├── app.env
│   ├── update-token
│   ├── github-token
│   └── registry/config.json
├── data/                     # 容器内 /data，含 app.db 和正式文件
└── control/                  # 当前/上一版本、操作状态、维护与镜像覆盖配置
```

Docker 新安装默认管理员用户名为 `admin`；密码在 `secrets/app.env` 随机生成。容器内部监听与宿主机发布地址是两回事，默认宿主机只绑定回环。

`install.env` 不是 shell 程序。不要 source 它，也不要把其中的镜像覆盖关系改成浮动 tag。所有管理操作需使用安装后的 `deploy.sh`。

## 模型和发布凭据

模型地址、能力和 Key 通过已认证管理后台配置，见[模型指南](models.md)。Sub2API 管理 Key、生成调用 Key、GitHub 只读凭据和 GHCR 拉取凭据用途不同，不能互换。

部署只使用为本项目准备的凭据文件/目录，不读取全局 Docker 认证，不把开发推送凭据拷到服务器。原始路径及权限也会核查，不能通过符号链接绕过。

## 变更与恢复

修改数据库/存储根目录、加密密钥或访问来源前先确认影响。数据库、文件和秘密要作为一致的恢复单元；只保留数据库可能不足以恢复素材或解密配置。

不要把历史日志里的端口/路径当作当前值，也不要为了重新运行初始化器删除已存在文件。模板与 Git ignore 不能替代权限和已跟踪文件检查。
