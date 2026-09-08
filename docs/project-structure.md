# 项目目录地图

这是现有源码的组织说明，不是重新搭建的空壳工程。业务目录、迁移历史、依赖锁文件和发布入口保持原位置。

## 根目录

| 路径 | 职责 | 注意事项 |
| --- | --- | --- |
| [.github/](../.github/WORKFLOWS.md) | 验证/发布工作流、协作模板 | 普通 push 不部署服务器 |
| [backend/](../backend/README.md) | API、业务约束、存储、任务与测试 | Prisma schema/迁移在此维护 |
| [frontend/](../frontend/README.md) | SPA、功能模块和前端测试 | 前端配置不能含服务端秘密 |
| [deploy/](../deploy/README.md) | 首次安装、独立更新器 | 不给 Web 应用挂载 Docker socket |
| [docker/](../docker/README.md) | 应用镜像入口与 SQLite 运维原语 | 与 deploy/ 的控制流程配合 |
| [release/](../release/README.md) | 数据兼容性声明 | 不存真实凭据或运行态 |
| [scripts/](../scripts/README.md) | 开发、测试、构建、文档和发布工具 | 高影响脚本不是普通测试的一部分 |
| [docs/](README.md) | 当前指南、规格、计划、历史记录 | 当前指南与历史状态分开 |
| [deploy.sh](../deploy.sh) | Linux 部署 CLI | 只接受已实现的命令和参数 |
| [Dockerfile](../Dockerfile) | 多阶段生产镜像 | 产物不包含本机数据/密钥 |
| [compose.yaml](../compose.yaml) | 本地容器参考配置 | 不替代正式安装/更新入口 |
| [package.json](../package.json) | 根命令入口 | 没有工作区依赖安装清单；不要在根运行 npm ci |
| [.env.example](../.env.example) | 本地容器示例 | 不等于 backend/.env，不含可用秘密 |
| [.gitignore](../.gitignore) / [.dockerignore](../.dockerignore) | 版本/构建上下文排除 | 忽略规则不自动清除已跟踪秘密 |
| [CONTEXT.md](../CONTEXT.md) | 产品领域术语 | 是领域模型，不是完成状态 |

## 后端切分

- `src/routes/`、`middleware/`：HTTP 入口、认证、权限与输入边界。
- `src/identity/`：统一成员、邀请、交接及写事务约束。
- `src/assets/`：正式素材、版本、授权引用与文件一致性。
- `src/creation/`、`skills/`：工作区修订、文字策划、方向与个人规则。
- `src/samples/`、`imageJobs/`：方向试样契约、持久任务、租约、保存与恢复。
- `src/sub2api/`：只读目录与显式调用绑定。
- `src/updates/`：应用侧版本信息与受限更新器通信。
- `src/services/`、`utils/`：兼容工具、供应商适配和共享基础能力。
- `prisma/`、`tests/`、`python/`：模型/迁移、隔离验证和受控 Python 图像工具。

## 前端切分

`src/pages/` 保留路由页面；`src/features/` 按 assets/creation/generation/identity/platforms/samples/skills/sub2api/updates 组织业务。

`components/`、`styles/` 管组件和样式；`api/`、`services/` 管通信；`store/`、`hooks/` 管页面状态。不要把服务器权威修订或授权边界降级成仅浏览器状态。

## 不应出现在 GitHub 的目录

`.local/`、`node_modules/`、构建输出、真实环境文件、数据库及其 WAL/SHM/journal、上传图片、日志和生产部署目录不属于源码交付。

安装后的 `/opt/ai-drawing-platform/app` 是**服务器运行目录**，不是仓库目录。其布局与权限见[配置说明](configuration.md)和[部署指南](release/command-deployment.md)。
