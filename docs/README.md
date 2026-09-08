# 文档中心

本索引把当前使用说明与阶段历史分开。基线为已发布的 **v1.0.0**；后续文档修订不改变发布标签。应用功能边界以[功能状态](features.md)和实际源码为准，服务器验收不能由发布成功推断。

## 按目标阅读

| 目标 | 入口 |
| --- | --- |
| 首次了解项目 | [项目首页](../README.md) · [目录地图](project-structure.md) |
| Windows 新 clone / 已有工作区开发 | [开发指南](development.md) |
| Docker 首次安装和日常运维 | [命令部署](release/command-deployment.md) · [发布索引](release/README.md) |
| 理解配置、账号和数据位置 | [配置说明](configuration.md) |
| 接入 Sub2API 或图片模型 | [模型配置](models.md) |
| 查模块边界、请求流与接口入口 | [架构](architecture.md) · [API 地图](api-map.md) · [领域术语](../CONTEXT.md) |
| 运行验证并保留证据 | [测试指南](testing.md) |
| 排查启动、401/403、模型或更新问题 | [故障排查](troubleshooting.md) |
| 了解完成范围与未完成项 | [功能状态](features.md) |
| 贡献代码或报告敏感问题 | [贡献指南](../CONTRIBUTING.md) · [安全约束](security.md) · [安全报告](../.github/SECURITY.md) |
| 看版本和历史决策 | [CHANGELOG](../CHANGELOG.md) · [首发记录](refactor/11-first-release.md) · [历史索引](history/README.md) |

## 模块入口

[后端](../backend/README.md) · [前端](../frontend/README.md) · [部署](../deploy/README.md) · [Docker](../docker/README.md) · [发布策略](../release/README.md) · [脚本](../scripts/README.md) · [GitHub 工作流/模板](../.github/WORKFLOWS.md)

## 规格、计划与历史记录

- [原始产品规格](specs/product-visual-refactor-handoff.md)：需求来源，不是已完成清单。
- [实施计划索引](plans/README.md)：设计和分解，不授权实际部署/删除/调用。
- [交付记录索引](refactor/README.md)：各阶段的实现、验证结果与局限。
- [阶段进度汇总](refactor/progress.md)：保留各阶段数字，不能跨套件简单相加。
- [旧 Windows 环境记录](WINDOWS_LOCAL_DEV.md)：历史机器/数据库配置，不作为新 clone 默认配置。
- [原 README 快照](history/readme-2026-09-08.md)：历史追溯，不照其中旧状态执行当前部署。

## 文档维护约定

当前说明优先链接源码和可执行命令，历史结果要标注阶段。相对路径以所在文档为基准；真实配置、数据库、日志和模型凭据只用代码样式提及，不能作为可提交附件。

```powershell
npm.cmd run docs:check
```

检查是离线的：验证已纳入 Git 候选文件的本地链接目标、必需文档及代码围栏；不访问外部 URL，不校验标题锚点，不执行示例命令。新增加的示例仍需人工核对权限、目录与执行顺序。
