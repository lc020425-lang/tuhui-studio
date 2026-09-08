# API 地图

这是定位源码和验证边界的索引，**不是完整 OpenAPI 规范，也不承诺所有旧接口已经统一**。准确请求/响应以当前路由、类型、验证器及测试为准；不要复制猜测的 JSON 调用生产或付费接口。

## 应用入口

装配见 [backend/src/app.ts](../backend/src/app.ts)，启动与恢复见 [server.ts](../backend/src/server.ts)。

| 路径前缀/入口 | 用途 | 权限与验证提示 |
| --- | --- | --- |
| `/api/health` | 基础健康检查 | 不等于模型已配置或生成成功 |
| `/api/runtime-status` | 当前应用运行状态 | 需要用户认证；只展示受控摘要 |
| `/api/user-auth` | 用户登录和会话相关接口 | 登录限流；用户信息接口需认证 |
| `/api/auth` | 保留的兼容认证入口 | 不自行按同名账号关联身份 |
| `/api/identity` | 成员、邀请、交接和事件 | 邀请公开步骤与管理员/成员步骤各有边界 |
| `/api/projects`、`/api/platforms`、`/api/schemes` | 项目、平台规范及方案 | 资源权限与修订由服务端核查 |
| `/api/assets` | 正式素材、版本与引用 | 私有授权、上传约束及引用保护 |
| `/api/skills` | 个人规则及版本 | 所有者/管理员边界，显式版本使用 |
| `/api/creation` | 工作区、文字策划与试样相关流程 | 输入修订、授权和任务准入；可能调用模型 |
| `/api/generate`、`/api/prompt`、`/api/agent` | 保留的生成/提示/代理工具 | 不作为无需授权的测试入口；可能产生费用 |
| `/api/gallery`、`/api/videos` | 兼容图库与视频功能 | 具体功能需对应配置与权限 |
| `/api/admin` | 供应商、Sub2API、站点及管理功能 | 不向普通会话返回原始管理凭据 |
| `/api/admin/updates` | 应用侧更新控制 | 当前管理员权限与固定更新器协议 |
| `/api/internal/update` | 内部维护/更新协调 | 机器认证控制面，不当作公网管理 API |

## 不要跨越的边界

- 浏览器携带的 userId/ownerId、角色、修订或任务状态不等于服务器授权。
- 数据库任务 request key 的幂等处理不表示任意上游支持重放 HTTP POST。
- 模型目录同步是读取管理数据；集中绑定是显式读取并保存受限调用凭据；生成又是单独的付费请求。
- 旧兼容入口不等于全部实现新的持久化/审核/导出契约。

定位路由见 [routes/](../backend/src/routes/)，对应回归在 [backend/tests/](../backend/tests/) 与 [frontend/tests/](../frontend/tests/)。新增接口应同时补鉴权、修订、错误与隐私测试，再更新本索引。
