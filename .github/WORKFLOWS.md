# GitHub 工作流与协作入口

## 验证工作流

[workflows/checks.yml](workflows/checks.yml)在 push、pull request 和复用调用时验证同一份源码：

1. Linux runner + Node 22 检出目标提交。
2. 检查迁移行尾及允许的历史字节例外。
3. 按锁文件安装依赖，关闭全局生命周期执行，再按已审查策略准备必要包。
4. 运行全部隔离测试（含文档检查回归）和生产构建。

普通检查只有仓库读取权限，不推镜像、不部署服务器。私有测试秘密由隔离进程生成，不继承模型 Key 或生产 DB URL。

## 正式发布工作流

[workflows/release.yml](workflows/release.yml)由稳定 `v*` 标签触发，并在脚本中严格确认 `vX.Y.Z` 格式：

- 先复用上述同源码检查，再进入发布 job。
- 发布 job 才具有内容/包写权限；先肯定核查标签身份及 Release 不存在。
- 构建应用与独立更新器 `linux/amd64` 镜像，生成并校验固定摘要清单。
- 打包明确允许的部署文件与校验和，再次核查后创建 Release。

这不是服务器自动部署工作流，不需要也不应该在这里上传服务器 SSH 私钥或生产 `.env`。新建标签会产生真实发布动作，不是无副作用的“试一下”。

## Issue、PR 与安全报告

- [Bug 模板](ISSUE_TEMPLATE/bug_report.md)
- [功能建议模板](ISSUE_TEMPLATE/feature_request.md)
- [PR 模板](PULL_REQUEST_TEMPLATE.md)
- [安全报告说明](SECURITY.md)

这些文件随默认分支 `main` 提供，GitHub 依据仓库功能设置和访问权限展示协作入口。工作流说明特意使用 `WORKFLOWS.md`：不要在 `.github/` 放 README，否则它会优先于根目录项目 README 被选为仓库首页。

本轮没有配置新机器人、自动依赖升级、远程部署密钥或收费服务。维护规范见[CONTRIBUTING](../CONTRIBUTING.md)。
