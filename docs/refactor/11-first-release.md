# v1.0.0 首次正式发布记录

> 首发阶段记录：下文保留 v1.0.0 发布时的源码、资产和分支状态。当前仓库首页/开发入口以[项目 README](../../README.md)为准；已发布标签不会随之后的文档或主分支整理移动。


## 已完成

- 用户已明确确认首次正式版本1.0.0，并提供部署目标；主机连接信息和凭证不写入Git。
- 发布标签：v1.0.0；源码：90955dadaeb9c151f8d7770e81196a859f24a12c。标签只创建一次，没有覆盖或移动旧标签。
- GitHub Stable release运行34176186105成功：先测试同一标签源码，再发布应用/更新器镜像、清单、部署包与校验和。
- 发布地址：https://github.com/lc020425-lang/ai-drawing-platform/releases/tag/v1.0.0
- 原开发分支保持codex/command-deployment，没有合并main，没有主动更改仓库或镜像可见性。
- 已通过有权限的GitHub接口实际下载三个Release资产，核对校验和；包内14个运行文件逐字节匹配标签源码，另一个文件匹配同版清单。下载不携带认证头跳转到其他站点，文件没有安装到服务器。

## 发布清单

- 版本：1.0.0
- 构建时间：2026-09-08T01:22:51.563Z
- 数据兼容世代：1
- 迁移指纹：1b3ec036af165f957e684a473dbe0eea478028b2d5e555ff8d9e36c0e74646f8
- 应用：ghcr.io/lc020425-lang/ai-drawing-platform@sha256:9a1915beb2c8eaf39ea30dd7dfb0de948f8002cdbf5cdc0f2514c69a77e4c888
- 更新器：ghcr.io/lc020425-lang/ai-drawing-platform-updater@sha256:dbc176e3ed472f677296f574123842f199a1112842886ea66baf5befe6f66442

校验和（来自同一次已验证的Release）：

~~~text
90b643c846023d045570ac86437f9042fac0a77470f1bde5f36ed628590c31cb  ai-drawing-platform-deploy.tar.gz
4ae374141759a3c279b9fa878b28bd2bdff85f8d200db32e8180756eed6510f1  release-manifest.json
~~~

## 仍待服务器验收

服务器安装和健康验收尚未完成；发布不等于服务器安装成功。拟用独立目录/opt/ai-drawing-platform/app，回环端口3001；连接后必须先确认linux/amd64、Docker/Compose、目录用途和端口空闲。域名由用户后续绑定，不主动开放公网端口、不修改防火墙或其他项目。

SSH用户名、端口和安全认证入口待用户提供；不猜测root登录，不读取SSH私钥。私有发布/镜像的只读凭证应在本机私下准备，不把开发推送凭证复制到服务器。首次安装生成新秘密与新数据库，不复制本地示例数据、模型密钥或生产配置。

本轮没有模型调用，没有远程数据库迁移或服务器操作。可复制安装/更新命令见[命令部署指南](../release/command-deployment.md)。已发布v1.0.0的源码保持不变；后续README状态修订属于开发分支文档更新，不重新标记或重建v1.0.0。
