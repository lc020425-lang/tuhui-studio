# draw.cqyxcy.cn 当前项目源码包

打包时间：2026-10-26 06:45:54 UTC。

源码来源：`/root/draw-local-new-20261013/project`。
线上 app/worker 镜像：`ai-drawing-platform:model-output-options-20261025`。
打包前已将工作目录中的 601 个前后端构建文件与线上 app 容器逐一比较，全部 SHA-256 一致；线上额外保留的旧版静态资源不属于本源码包。

包含前后端源码、测试、依赖清单和锁文件、Prisma 数据库结构与迁移、静态素材及许可证、Docker/Compose 配置、部署脚本、环境变量示例和文档。
另外收录本机部署使用的 `maintenance/` 图片保留清理脚本及测试、大肥鱼功能指南和系统提示词文本。

未收录 node_modules、dist 等构建产物、缓存、日志、历史压缩包、真实 .env/runtime.env、密钥、数据库内容、用户上传及生成文件。
这是源码归档；业务数据和运行凭据未备份。

开发和部署参见 `README.md`、`UBUNTU_DEPLOY.md`、`docs/DOCKER_DEPLOY.md`。
环境变量请根据 `.env.example` 为目标环境单独配置。`maintenance/` 原为本机部署目录的独立挂载脚本，项目根目录 Compose 模板没有启用该服务。

可在解压后的项目根目录执行 `sha256sum -c SOURCE_FILES.sha256` 校验文件。
