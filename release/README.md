# 发布策略数据

此目录保存发布者维护的版本兼容性声明，不保存 Release 下载资产、镜像、配置秘密或服务器数据库。

## compatibility.json

[compatibility.json](compatibility.json)的 `dataEpoch` 表示业务数据兼容世代。它不是应用版本号，也不是迁移数量。

即使 SQL 不变，如果新状态值或数据语义让旧代码无法安全读取，维护者也必须重新评估并调整世代。不要为了允许回滚擅自调低它。

更新器还比较实际迁移清单的指纹。只有世代与迁移指纹等门禁满足时才提供兼容回滚；两个值相同仍不代替每次发布的真实回归。

## 发布身份

正式版本由已确认的 `vX.Y.Z` 标签、40 位源码提交和同一次构建时间生成。`package.json` 的版本号单独不能证明某次镜像已经发布。

发布资产由 [scripts/release/](../scripts/release/README.md) 生成；GitHub 工作流见[工作流说明](../.github/WORKFLOWS.md)。固定摘要、构建时间与首发证据见[v1.0.0 记录](../docs/refactor/11-first-release.md)。

历史迁移有经过明确核准的字节例外，不能批量格式化或为了消除行尾提示改写。详见[发布与更新协议](../docs/release/docker-updates.md)。
