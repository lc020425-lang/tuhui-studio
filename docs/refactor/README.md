# 阶段交付记录

这些文件保留对应阶段的实现、证据与限制。当前功能读[功能状态](../features.md)，当前发布读[首发记录](11-first-release.md)，不要从某个旧标题推断今天仍未发布或某 Key 仍可用。

| 顺序 | 内容 |
| --- | --- |
| 00 | [本地版本与差距审计](00-local-gap-audit.md) |
| 01 | [身份与个人规则](01-identity-skills-delivery.md) |
| 02 | [权威工作区与文字策划](02-authoritative-planning-delivery.md) |
| 03 | [持久图片任务基础](03-persistent-image-jobs.md) |
| 04 | [只读模型目录](04-sub2api-readonly-catalog.md)，调用配置以后续07为准 |
| 05 | [方向试样工作流](05-sample-workflow-delivery.md) |
| 06 | [试样页面与参数细节](06-sample-polish.md) |
| 07 | [集中调用绑定与当时的真实调用](07-sub2api-invocation-and-live-validation.md) |
| 08 | [发布/受限更新实现](08-release-updates.md) |
| 09 | [全新隔离容器验收](09-docker-container-acceptance.md) |
| 10 | [统一命令部署与 Linux 并发修复](10-command-deployment.md) |
| 11 | [v1.0.0 正式发布](11-first-release.md) |

补充设计和边界：

- [阶段进度](progress.md)、[本地验证入口](local-verification.md)
- [策划契约](creation-planning-contract.md)、[规划适配](planning-adapter-notes.md)
- [身份设计](identity-design.md)、[交接界面](identity-handoff-ui.md)
- [素材任务存储](image-job-storage-notes.md)、[方案边界](scheme-boundary-notes.md)
- [技能后端](skills-backend.md)、[技能页面](skills-ui-notes.md)
- [Docker 安装脚本策略](docker-script-policy.md)、[平台规则编辑](platform-rule-editor.md)

真实 `.local/` 验证证据不进 Git，文档中的路径只是当时本机的记录位置。历史模拟输入不应描述成真实生成图；历史真实调用也不等于本轮再次授权调用。
