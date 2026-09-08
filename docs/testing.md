# 测试与验证

## 默认入口

在配置完成、依赖已审查安装的开发分支根目录：

```powershell
npm.cmd run docs:check
npm.cmd test
npm.cmd run build
```

`npm.cmd test` 依次运行 tooling、backend、frontend、foundation。日志保存在 `.local/test-runs/<run>/`；每个套件都有日志和退出状态。失败输出会保留较完整的脱敏尾部，不应只看终端最后一行。

## 定向运行

```powershell
npm.cmd run test:tooling
npm.cmd run test:backend -- tests/sqliteConnectionIntegration.test.ts
npm.cmd run test:frontend -- tests/workflowRecovery.test.ts
npm.cmd run test:foundation
```

可选文件参数必须指向实际存在的本地测试文件；一个文件缺失不能被另一个匹配文件掩盖。

## 隔离边界

[测试环境构造器](../scripts/testing/process-environment.cjs)为每次入口创建独立临时目录、空 dotenv、随机测试秘密和明确的环境变量清单；不会继承真实 provider Key、代理、DB URL 或 NODE_OPTIONS。

[网络守卫](../scripts/testing/offline-network.cjs)只允许本测试进程创建的回环 fixture 服务。真实数据库用例从审查过的 schema/迁移构建新的 SQLite fixture，不重置活跃库。

直接运行 `vitest` 或 `test:watch` 不等于通过受控入口，不能作为“未调用外部服务”的保证。不要对真实 `.env`、生产库或付费模型跑普通回归。

## 类型与生产构建

根 [build-local.cjs](../scripts/build-local.cjs)运行：后端 tsc、前端应用类型检查、前端 Node/Vite 配置类型检查和 Vite 生产构建。开发后端的 transpile-only 热更新不替代这些检查。

构建使用明确环境变量清单，不应依赖开发账号、模型 Key 或在线生成结果。

## 文档检查

[docs/check.cjs](../scripts/docs/check.cjs)检查 Markdown 必需入口、常规相对/引用式本地链接、代码围栏以及不应出现的私有/凭据链接。它不会读取链接指向的数据库或配置内容，不请求外部 URL、不检查标题锚点，也不执行代码块。

因此“文档检查通过”不等于服务器已登录、外链可达或示例命令已经在当前库执行。新环境/数据库操作仍需人工核对前提。

## 显式选择的验证

- **Docker 隔离验收**：按[独立验收指南](../scripts/docker-acceptance/README.md)创建新资源并保留证据。普通测试不会替你启动 Docker 或删除卷。
- **真实模型调用**：需明确授权、明确模型/参数/预算、合成或获准输入；不因超时自动重发。账单和实际输出分别确认。
- **服务器验收**：确认主机、架构、权限、目录、端口和数据用途；GitHub CI 通过不能代替它。

## 结果解读

Foundation 与部分后端数据库用例有重叠，不能把数字简单相加。平台特有跳过项、未实现用例和未运行验证要分别说明。

历史报告中的“0 漏洞”只对应当时的依赖审计，不代表当前依赖状态或完整安全审计。首发的实际测试/发布证据见[v1.0.0 记录](refactor/11-first-release.md)；每次修改仍应执行相关回归。

## 本轮保留的间歇失败记录（2026-09-08）

文档整理时，首次 Windows 完整回归在 `imageJobs.test.ts` 的实时心跳场景出现一次状态断言失败（期望 saving，实际 generating）；随后的同文件定向复验30项通过。失败日志与复验日志保留在本机忽略目录。

本轮未修改该任务实现、计时、超时或断言，也没有据此宣称根因已经修复。若该场景重现，应保留时序/负载证据并单独定位，不能靠放宽超时、跳过测试或重复运行掩盖间歇失败。
