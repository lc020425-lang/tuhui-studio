# 图绘 TUHUI 文档中心

本组文档以 2026-10-26 完整源码导入为基线；命令以根 `compose.yaml` 和前后端各自 `package.json` 为准。

当前生成、Agent、清理、发布与备份的修订以及本次迁移顺序，见[架构修复与上线核对](ARCHITECTURE_REPAIR_2026-11-18.md)。

| 目的 | 文档 |
| --- | --- |
| 项目定位、命名、快速启动 | [项目首页](../README.md) |
| 当前页面与功能边界 | [功能说明](FEATURES.md) |
| 个人/单团队模式、成员与共享边界、模式切换 | [个人版与团队版](PERSONAL_TEAM.md) |
| 服务拓扑、数据与任务流程 | [架构](ARCHITECTURE.md) |
| 路由、鉴权和主要接口 | [API 概览](API_OVERVIEW.md) |
| 本地环境、预览、测试与构建 | [开发指南](DEVELOPMENT.md) |
| 环境变量、密钥、模型与端口 | [配置说明](CONFIGURATION.md) |
| 部署、升级、备份和排障 | [运维指南](OPERATIONS.md) |
| GitHub 检测、管理员更新/回退及宿主更新器 | [版本管理](VERSION_UPDATES.md) |
| 核心业务逻辑检查、修复与待办 | [项目检查记录](PROJECT_REVIEW.md) |
| Gitleaks、Semgrep CE、精确审查记录、失败门禁与报告维护 | [安全检查](SECURITY_CHECKS.md) |
| 协作约定 | [贡献指南](../CONTRIBUTING.md) |
| 本次整理内容 | [变更记录](../CHANGELOG.md) |
| 第三方代码与素材限制 | [许可声明](../THIRD_PARTY_NOTICES.md) |

## 专题与历史材料

| 内容 | 原有材料 | 阅读方式 |
| --- | --- | --- |
| Docker 细节 | [DOCKER_DEPLOY.md](DOCKER_DEPLOY.md)、[Ubuntu 说明](../UBUNTU_DEPLOY.md) | 含历史环境记录，当前入口以运维指南为准 |
| Agent 方案 | [AGENT_RUNTIME.md](AGENT_RUNTIME.md)、[AGENT_ARCHITECTURE.md](AGENT_ARCHITECTURE.md)、[AGENT_MODULE_DESIGN.md](AGENT_MODULE_DESIGN.md) | 区分设计方案、早期实现与当前入口 |
| 队列迁移 | [QUEUE_MIGRATION.md](QUEUE_MIGRATION.md) | 历史演进，不替代当前迁移目录 |
| 输出参数 | [MODEL_OUTPUT_OPTIONS.md](MODEL_OUTPUT_OPTIONS.md) | 能力受具体上游通道限制 |
| 二次开发规划 | [SECONDARY_DEVELOPMENT_PLAN.md](SECONDARY_DEVELOPMENT_PLAN.md) | 规划不等于已上线 |
| 界面调整 | [UI_REFACTOR_20261025.md](UI_REFACTOR_20261025.md) | 历史变更背景 |
| 手工测试 | [TEST_PLAN.md](TEST_PLAN.md) | 在自己的测试环境填写账号与地址 |
| 大肥鱼使用 | [功能指南](../DAFEIYU_FEATURE_GUIDE.md) | 同时遵守角色素材许可 |

历史材料中可能出现原服务器目录、已移除模块或未包含的验收文件，不构成当前部署参数或验收证明。
