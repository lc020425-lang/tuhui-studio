# Windows 本地开发环境

> 历史机器/profile 记录，不是新 clone 的默认账号、数据库或当前发布状态。请先读[当前 Windows 开发指南](development.md)和[配置说明](configuration.md)。原文保留用于追溯。


本文件只描述 `D:\Projects\ai-drawing-platform` 的本地环境，不是生产部署说明。未操作 WSL、Docker、sub2api、数据卷或其他项目，未提交或推送 Git。

## 访问与账户

- 前端（Vite 热更新）：`http://127.0.0.1:5173/login`
- 后端健康检查：`http://127.0.0.1:3001/api/health`
- 管理员用户名：`localadmin`。统一登录页会同时建立管理员及关联用户会话。
- 密码仅保存在本机 `backend/.env` 的 `ADMIN_PASSWORD`。请在本机编辑器私下查看，不要复制到聊天、日志或 Git。
- JWT 签名密钥、配置加密密钥及管理员密码由 Node `crypto.randomBytes` 分别生成；没有使用默认密码。
- `backend/.env` 的 NTFS 权限已限制为当前用户和 SYSTEM。

## 启动、状态、停止

从项目根目录运行：

```powershell
powershell.exe -NoProfile -File .\scripts\local-dev.ps1 Status
powershell.exe -NoProfile -File .\scripts\local-dev.ps1 Stop
powershell.exe -NoProfile -File .\scripts\local-dev.ps1 Start
```

启动器拒绝重复启动及占用端口，不会终止占用端口的其他程序。仅启动已安装的本项目 Node/Vite/ts-node-dev，隐藏辅助窗口，并分别保留 stdout/stderr。

停止器校验记录的 PID、启动时间及本项目启动脚本路径后，只终止这两个启动器及其子进程树。`Stop` 不删除数据库或日志；活动服务若 PID 已复用则拒绝终止；已经 Stop 的历史记录不会再被当作活动进程检查。

- 进程记录：`.local/dev-processes.json`
- 分次终端日志：`.local/logs/backend-*.stdout.log`、`*.stderr.log`，前端同理。
- 应用日志：`.local/logs/backend/combined.log`、`error.log`
- 后端使用 `--respawn --transpile-only`；类型检查由独立构建完成。
- 服务停止/重启期间，打开的页面可能短暂报权限加载失败或 Vite `ECONNREFUSED`；健康恢复后刷新即可。没有为此修改已有 UI。
- 实测过 Stop → 两个端口释放 → Start → 登录/健康恢复。

## 本地配置与数据库

- 后端环境：`backend/.env`
- 前端环境：`frontend/.env.local`
- SQLite：`.local/data/windows-dev-20260906.db`
- 图片/视频：`.local/uploads`、`.local/videos`
- 环境用途标记：`.local/environment-created.json`

新库创建前已验证路径不存在；对 29 个迁移记录了校验和并审查后，仅对该新库执行 `prisma migrate deploy`。未执行 reset、覆盖已有数据库、连接生产库或复制生产数据。迁移内历史表重建/删除只发生在这次新建的本地库内。

数据库与当前 Prisma schema 无差异，`integrity_check` 为 `ok`，外键检查为空。服务启动负责初始化管理员和默认站点配置。图像/视频任务总数均为 0，没有伪造生成结果。

监听均为 IPv4 `127.0.0.1`；Vite API 代理也指向回环地址。`TRUST_PROXY=loopback` 匹配 Vite 的转发头；CORS 配置为本地来源。没有修改防火墙。

启动子进程使用受限环境变量清单，不继承系统的模型凭据、代理、`DATABASE_URL`、`NODE_OPTIONS` 或 dotenv 路径覆盖。

真实环境文件、`.npmrc`、`.local/`、数据库（含 journal/WAL）、日志、node_modules 和构建输出均被 Git 忽略。不要丢失配置加密密钥，未来保存的模型配置依赖它解密。

## 依赖与安装脚本

保留 Node 24.18.0、npm 11.16.0、Prisma 5、Express 4、前端 Vite 6，不替换系统 Node，不升级这些主版本。

本次兼容更新：

| 范围 | 变更 | 原因 |
| --- | --- | --- |
| 前后端 | nanoid 3.3.16 → 3.3.18 | 修复特殊自定义生成器 size=0 无限循环 |
| 前端 | PostCSS 8.5.22 → 8.5.23 | 修复 sourceMappingURL 任意 map 文件读取；8.5.22 仍受影响 |
| 后端开发工具依赖 | PostCSS 8.5.22 → 8.5.28 | 同类漏洞，保留 8.x |
| 后端 | qs 6.15.3 → 6.16.0，项目 override | Express/body-parser 的 ~6.15.1 范围未覆盖修复版；修复数组限制绕过/DoS |
| 前端开发依赖 | 新增 @types/node 22.x | 与后端类型基线一致，补齐 Vite/Vitest 配置的 Node 类型；并不安装/更换 Node |

前端实际审计最初为 2 项；后端为 5 项（包括 qs 问题导致的 Express/body-parser 间接项）。最终完整依赖审计均为 0。nanoid/PostCSS 在本项目是开发/构建链依赖，未发现业务直接调用 nanoid 自定义生成器；qs 位于后端实际请求解析链。审计为 0 不等于完整安全审计通过。

npm 11.16 的脚本审批提示目前仅为 advisory，先前 `npm ci` 不代表脚本未执行。当前采用两层措施：

1. 前后端各自的、被忽略的 `.npmrc` 设置 `ignore-scripts=true`，所有依赖更新也显式带 `--ignore-scripts`。
2. `package.json.allowScripts` 只记录已审查的精确版本：前端 `esbuild@0.25.12`；后端 `prisma@5.22.0`、`@prisma/engines@5.22.0`、`@prisma/client@5.22.0`。分别用按包名限定的 `npm rebuild <package> --ignore-scripts=false --foreground-scripts` 执行。

未使用全局审批、`--all` 或 `npm audit fix --force`。Prisma 脚本分别检查 Node 版本、准备对应 Windows 引擎、生成本项目客户端；生成时关闭自动安装及更新提示。esbuild 脚本核验已安装的 Windows 二进制。Sharp 此版本没有待审批生命周期脚本；本机图像处理探针已通过。fsevents 是 macOS 可选包，在 Windows 未安装、不批准。

## 验证与已修复环境问题

- Node engines：所有已安装包均接受 Node 24.18.0。
- 原生探针：Prisma 5.22 客户端、Sharp PNG 编码、esbuild TS 转换通过。
- 后端单元/契约测试：156 通过；12 个真实数据库用例默认跳过，由隔离 foundation 套件覆盖。
- Foundation 独立套件：78 通过，包括上述全部 12 个真实 SQLite 用例。
- 前端测试：7 通过（工作流恢复及 Vite 嵌入画布路由回归）。
- 前后端生产构建通过；前端 `npm run typecheck` 还检查 `tsconfig.node.json`，避免配置类型错误被应用构建漏掉。
- SQLite 迁移、完整性、外键、schema 一致性、登录、未认证访问拒绝、CORS、本地 API 代理通过。
- Vite WebSocket 实际收到 CSS 更新；后端源文件时间戳变化触发监听进程重启并恢复健康。探针未改变源码内容。

Windows foundation 修复：目录链接使用 junction，生成的 Prisma 路径使用正斜杠，临时目录使用 OS 实际路径；新增拒绝非测试路径、目录链接及链接客户端的回归检查。不会因此允许测试访问任意数据库。

Vite 修复：把 `/canvas-runtime-v016/` 及嵌入页实际使用的 `/canvas-runtime-v016/canvas` 映射到该运行时的 `index.html`，保留主题参数，避免误回退到主应用。没有修改画布组件或 UI 布局。

验证日志、审计 JSON、迁移校验和及健康结果位于被忽略的 `.local/verification/`。单元测试运行时使用本次生成的断网守卫，仅允许本进程创建的本地测试 HTTP 服务；模型调用使用 mock。Foundation runner 使用新临时目录及独立生成客户端，不加载项目 `.env`，不连接本地开发库或生产库。临时诊断库保留在系统临时目录 `drawing-schema-check-*`，未递归删除。

## 模型及未完成部分

- **未配置不等于未实现：** 图像、视频、语言/视觉模型均未启用，缺少各自的 API Key、Base URL、模型 ID、调用协议和能力配置。当前只有迁移带来的两个禁用且空密钥的提供商占位记录；没有从 sub2api 导入或同步。
- 产品分析/电商工坊的语言模型列表会返回明确的未配置错误（HTTP 400），页面可能显示“加载语言模型失败”。不能据此声称 AI 功能已验证。
- 需要外部图片托管的特定视频/图生图链路，还可能需要 ImgBB Key；本次未配置、未调用。
- 可运行的页面包括统一登录、快速生图空态、产品项目、平台管理、资产/画廊空态、创作 Agent、视频/产品工具/电商工坊界面、管理员概览和画布。仅验证页面与本地管理/查询能力，没有验证真实模型生成。
- UI 重构保留原状。源码中，新创作流程上传的 `data:` 产品图不会持久化到方案草稿，刷新后需重传；结果区说明可送画布，但实际渲染只有查看原图链接，没有该直接操作。这些不属于本次环境修复。

- 嵌入画布自带的独立 Canvas Agent 面板显示未连接；本次未安装/启动额外 Agent，也未执行页面里的安装命令。画布库首页已实际渲染并截图留证。
- 最终隐私检查覆盖 237 个已跟踪/未忽略文件及本次日志，未发现生成的秘密值泄漏；没有真实环境、数据库、日志或 node_modules 进入 Git 候选文件。

## 启动器状态回归

`powershell.exe -NoProfile -File .\scripts\tests\local-dev-state.test.ps1` 已通过。测试只在新建隔离目录复制脚本并模拟进程/端口，不启动或终止真实进程；覆盖已停止历史 PID 的 Start/Stop/Status，以及活动记录对非本项目 PID 的拒绝。
