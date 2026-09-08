# 开发、验证与发布脚本

根 [package.json](../package.json) 提供日常入口。脚本职责不同：有的只检查，有的创建资源，不应把目录内所有脚本一股脑执行。

## 日常入口（仓库根目录）

| 命令 | 行为 |
| --- | --- |
| `npm.cmd run dev` | Windows 受控启动本项目前后端，拒绝重复/端口冲突 |
| `npm.cmd run dev:status` | 查看进程与回环监听状态 |
| `npm.cmd run dev:stop` | 核对进程身份后停止，不删除数据 |
| `npm.cmd test` | 工具、后端、前端、Foundation 隔离测试 |
| `npm.cmd run test:tooling` | 仅工具回归 |
| `npm.cmd run build` | 后端编译、前端两套类型检查、生产构建 |
| `npm.cmd run docs:check` | 离线 Markdown 入口/相对链接/围栏检查 |

[init-local.cjs](init-local.cjs)仅用于全新 clone。它只创建配置和新目录，不迁移数据库；已有 `.env`/`.local`/数据库时拒绝。参见[开发指南](../docs/development.md)。

## 工具分组

- [testing/](testing/)：隔离进程环境、网络守卫及工具测试；新测试被根工具套件收集。
- [docs/check.cjs](docs/check.cjs)：文档检查。不会读取目标链接文件内容、加载 dotenv、下载依赖或请求外部链接；拒绝指向私有运行态和链接目录的本地文档入口。
- [release/](release/README.md)：元数据、清单、发布前只读核查和部署包。
- [docker-acceptance/](docker-acceptance/README.md)：显式选择的全新容器安装/更新/恢复验收。

## 旧入口和高影响操作

`start.sh`、`stop.sh`、`maintenance.cjs` 属于兼容/底层维护入口，不是当前推荐的 Windows 启动或正式 Docker 更新方式。

不要把 Foundation 或容器验收当成针对生产库的测试。所有真实模型调用、数据库迁移、服务器安装、标签发布与 Docker 资源操作都要先核对范围，不自动重试未知结果或删除现场。
