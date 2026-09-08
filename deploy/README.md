# 正式部署与独立更新器

普通运维优先使用根 [deploy.sh](../deploy.sh)，不要拼接底层脚本代替它的安装/路径/版本校验。

```bash
bash deploy.sh --help
sudo bash deploy.sh doctor
```

完整首次安装、私有认证、更新和兼容回滚命令见[命令部署指南](../docs/release/command-deployment.md)。默认目录 `/opt/ai-drawing-platform/app`，回环端口 `3001`；安装前必须确认目标和已有数据用途。

## 文件职责

| 文件/目录 | 职责 |
| --- | --- |
| [setup.cjs](setup.cjs) | 全新目录、随机秘密、数据布局与初始状态准备 |
| [commands/prepare.cjs](commands/prepare.cjs) | 可信清单、镜像身份、宿主机路径与配置检查 |
| [commands/initialize.cjs](commands/initialize.cjs) | 已核验输入的复制、端口/来源设置与安装入口保存 |
| [compose.release.yaml](compose.release.yaml) | app 与独立 updater 的正式模板 |
| [updater/](updater/) | 版本发现、明确操作、状态机、Docker/文件边界 |
| [updater/Dockerfile](updater/Dockerfile) | 更新器镜像，含所需 Node/Docker CLI/Compose |

## 不变量

- `app` 目录必须不存在；即使空目录也不覆盖。
- 只使用清单中的固定摘要；不回退到 `latest`。
- Web 应用不挂 Docker socket；更新器控制面不发布公网端口。
- 所有 Compose 操作固定项目并同时使用 `compose.yaml` 与 `control/image.override.json`。
- `install.env` 作为数据校验，不作为 shell 脚本 source。
- 操作丢失响应不等于未提交；先查状态，不自动重发升级请求。
- 回滚需要满足兼容性；没有目标或状态不明确时保持拒绝。

## 私密运行文件

真实安装的 `secrets/`、`data/`、`control/`、`install.env` 不属于源代码，不放进本目录提交。秘密、数据库和正式文件必须一起纳入独立恢复计划。安装器不会给你自动生成上游模型调用权限。

发布记录见[v1.0.0](../docs/refactor/11-first-release.md)，本地隔离 Docker 验收说明见[验收工具](../scripts/docker-acceptance/README.md)。
