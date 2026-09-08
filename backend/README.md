# 后端

Express + TypeScript API、SQLite/Prisma 5 数据层、正式素材、身份权限、创作工作区、试样任务、模型适配与更新控制。

## 入口与目录

- [src/server.ts](src/server.ts)：启动、环境校验、初始化、任务恢复和安全停止。
- [src/app.ts](src/app.ts)：HTTP 中间件、路由装配、健康与运行状态。
- [src/routes/](src/routes/) / [src/middleware/](src/middleware/)：接口与访问控制。
- [src/identity/](src/identity/)、[src/assets/](src/assets/)、[src/creation/](src/creation/)、[src/skills/](src/skills/)：主要领域模块。
- [src/samples/](src/samples/)、[src/imageJobs/](src/imageJobs/)：方向试样与持久任务。
- [src/sub2api/](src/sub2api/)、[src/updates/](src/updates/)：上游接入与受限更新通信。
- [prisma/schema.prisma](prisma/schema.prisma)、[prisma/migrations/](prisma/migrations/)：数据模型与不可随意重写的迁移。
- [tests/](tests/)：单元、契约和新建隔离数据库验证。

## 开发命令

先完成[根开发指南](../docs/development.md)，日常从**仓库根目录**运行：

```powershell
npm.cmd run dev
npm.cmd run test:backend
npm.cmd run test:backend -- tests/sqliteConnectionIntegration.test.ts
npm.cmd run build
npm.cmd run dev:stop
```

根启动器只管理本项目进程、回环端口及脱敏终端日志。不要把直接运行后端开发监听器视为同等的环境隔离入口。

## 配置和数据库

真实配置为 `backend/.env`；[.env.example](.env.example)仅作字段参考。新 clone 使用根初始化器生成独立秘密，不复制生产或其他开发者的配置。

初始化器只写配置，不迁移数据库。只有明确创建的新 SQLite 库才可按开发指南迁移；已有库需要先确认用途、备份及兼容性。`db:migrate`/`db:seed` 等底层命令存在不代表可以对当前库随意执行。

管理员密码、JWT 和配置加密密钥不回显、不提交。加密密钥更换可能使已有模型配置不可读，不能把重新生成秘密当作修复登录或模型失败的方法。

接口索引见[API 地图](../docs/api-map.md)，正式文件规则见[存储说明](src/assets/STORAGE.md)，模型契约见[模型接入](../docs/models.md)。
