# 本地验证入口

- 根目录 `npm.cmd test`：工具、后端、前端和独立 Foundation 四套测试。
- `npm.cmd run test:backend -- tests/runtimeStatusPrivacy.test.ts`：单个后端文件。
- `npm.cmd run test:frontend -- tests/studio-navigation.test.ts`：单个前端文件。
- `npm.cmd run build`：后端 tsc、前端两套类型检查和 Vite 生产构建。
- `npm.cmd run dev:status` / `dev:stop` / `dev`：只管理本项目回环服务。

测试入口使用新的 OS 临时目录、空 dotenv 文件、独立随机测试秘密和明确环境变量清单，不继承系统 provider Key、代理或 DB URL。Node 网络守卫仅允许该测试进程创建的回环 HTTP fixture；没有修改系统网络/防火墙。测试日志自动遮盖运行器生成的秘密。

证据保存于 `.local/test-runs/<run>/`，每个 suite 有日志和退出状态；fixture 保留不递归删除。Foundation 的真实 SQLite 用例与 unit suite 的默认跳过项分开记录。

**Fresh clone only：** `node scripts/init-local.cjs` 必须在建立任何 `.local` 工作目录之前执行，生成环境而不创建/迁移数据库。它遇到既有 `.env`、`.local` 或 DB 就拒绝，不要为了重跑删除已有数据。本次仓库已有环境，不执行该初始化命令。正式迁移/配置切换会单独核验目标与用途。

依赖安装仍在 backend/frontend 分别执行 `npm.cmd ci --ignore-scripts`；按 package.json 固定审批版本审查并单独 rebuild 必要包，不全局放开脚本。根 package.json 仅是命令入口，无项目依赖，不需要在根目录执行 npm ci。
