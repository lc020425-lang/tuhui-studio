# 应用镜像与 SQLite 运维工具

本目录服务于根 [Dockerfile](../Dockerfile) 及 [deploy/](../deploy/README.md)，不是另一套服务器安装入口。

## 组成

- [build-dependency-policy.cjs](build-dependency-policy.cjs)：Linux Node 22 下核对锁定版本、安装脚本清单及必要引擎准备。不是 Windows 生命周期审批工具。
- [docker-entrypoint.sh](docker-entrypoint.sh)：应用容器启动前的环境/数据库检查与启动衔接。
- [ops/](ops/)：SQLite 一致性快照和迁移预演原语，由受限更新流程调用。

## 构建/运行边界

多阶段镜像构建使用固定锁文件和逐包审查策略；运行层提供构建后的前端、后端和所需工具，不运行开发监听器。

不要把 `.env`、数据库、日志、node_modules 或其他项目文件发送到 Docker 构建上下文；[.dockerignore](../.dockerignore)是防线之一，不替代提交前核查。

根 [compose.yaml](../compose.yaml) 是本地容器参考，不应拿来接管正式安装的数据库或替代 `deploy.sh update`。不要执行无项目范围的 stop/down/prune，也不要用 `down -v` 修复环境。

## 验收

隔离容器验收是显式选择的高影响测试：会构建镜像并创建本项目专属的新容器/数据资源，不在普通 `npm.cmd test` 中运行。先阅读[验收步骤](../scripts/docker-acceptance/README.md)，确认本机 Linux/amd64 引擎、可用空间与保留策略。

发布镜像已构建，不意味着目标服务器已验收；ARM64、rootless/远程 Docker 等其他运行方式不在当前正式支持验证范围。
