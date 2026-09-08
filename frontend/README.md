# 前端

React + TypeScript + Vite 单页应用。业务新模块与旧兼容工具并存；页面可打开不代表全部新工作流已经完成。

## 结构

- [src/App.tsx](src/App.tsx)：路由与权限入口。
- [src/pages/](src/pages/)：页面；[src/features/](src/features/)按业务域组织功能。
- [src/components/](src/components/)、[src/styles/](src/styles/)：组件、壳层和样式。
- [src/api/](src/api/)、[src/services/](src/services/)、[src/store/](src/store/)、[src/hooks/](src/hooks/)：通信和页面状态。
- [tests/](tests/)：组件、会话、竞态、参数及页面契约回归。
- [vite.config.ts](vite.config.ts)：开发端口、代理、允许主机与构建配置。

## 安全启动

从仓库根目录用受控入口：

```powershell
npm.cmd run dev
npm.cmd run test:frontend
npm.cmd run test:frontend -- tests/workflowRecovery.test.ts
npm.cmd run build
```

默认的本地配置会把前端绑定到 `127.0.0.1:5173` 并代理到后端 `127.0.0.1:3001`。不要绕过配置直接启动 Vite：裸配置的 host 回退并不等于本机专用安全入口。

首次使用先看[Windows 开发指南](../docs/development.md)。在 frontend 目录执行 `npm.cmd run typecheck` 可检查应用与 Vite 配置类型；生产构建优先用根 `npm.cmd run build` 同时检查前后端。

## 页面与权限

主入口为 `/login`、`/projects`、`/create`、`/asset-library`、`/skills`；后台通过 `/admin-embedded`。画布、图库、视频和产品工具保留兼容路由，完成范围见[功能状态](../docs/features.md)。

后端才是权限、修订、资产归属和任务状态的权威。页面切换、登出、撤权或保存冲突时，迟到响应不能重新写入旧状态；不要为了消除提示跳过这些保护。

## 配置

真实开发配置在 `frontend/.env.local`；[.env.example](.env.example)是公开模板。`VITE_` 配置是面向浏览器的设置，不能放服务端秘密、模型 Key 或 GitHub/GHCR 凭据。

没有模型 Key 时可以验收资料、页面和已有内容，不应模拟成功生图或绕过任务准入。详见[模型接入](../docs/models.md)。
