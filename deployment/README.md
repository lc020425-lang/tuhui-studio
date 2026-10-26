# 当前线上部署结构

`compose.yaml` 保留当前线上 app、worker、PostgreSQL、Redis 和 migrate 服务结构。
`.env.example` 和 `runtime.env.example` 保留所需配置项，运行密钥已改为占位值。

新部署请优先使用项目根目录的 `deploy-ubuntu.sh` 和部署文档。若采用本目录结构，需先在项目根目录构建模板 `APP_IMAGE` 指定的镜像，然后将两个示例复制为 `.env` 与 `runtime.env`，配置一致的数据库密码、JWT 密钥和加密密钥，并创建所需的外部网络。

这里不包含任何数据库记录、Redis 队列、图片或视频文件。
