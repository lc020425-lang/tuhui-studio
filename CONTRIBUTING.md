# 贡献指南 / Contributing to TUHUI Studio

欢迎参与 **图绘 TUHUI Studio** 开源社区共建！提交代码或建议前，请先阅读[开发指南](docs/DEVELOPMENT.md)、[系统架构](docs/ARCHITECTURE.md)与[行为准则](CODE_OF_CONDUCT.md)。当前基线为 PostgreSQL 16 + Redis 7 + 独立 Worker。

## 开发与提交流程

1. Fork 本仓库并从 `main` 创建特性或修复分支（如 `feat/xxx`、`fix/xxx`）。
2. 使用锁文件安装依赖（`npm --prefix backend ci`、`npm --prefix frontend ci`）；变更接口、配置、权限或任务行为时同步更新文档与 `.env.example`。
3. 对业务判断、权限隔离、配额补偿与恢复逻辑补充自动化测试，保持前后端 ESLint **0 errors / 0 warnings**。
4. 本地验证：
   ```bash
   npm --prefix backend run build
   npx --prefix backend eslint src tests --max-warnings 0
   npm --prefix backend test

   npx --prefix frontend eslint . --max-warnings 0
   npm --prefix frontend run build
   npm --prefix frontend test
   ```
5. 按 [PR 模板](.github/PULL_REQUEST_TEMPLATE.md) 如实说明背景、验证范围与迁移影响，不虚报未执行的测试项。

## 数据库迁移与兼容原则

- 新迁移须在独立开发库生成并保存在 `backend/prisma/migrations/`，生产环境仅应用已审查迁移。
- 不重写已发布的历史迁移，不用 `migrate dev`、`db push` 或清空数据库代替正式升级。
- API 与 Worker 共用任务及配置结构；调整状态机、队列载荷或密钥格式时，须评估重启恢复、幂等防重与配额退还兼容性。

## 安全、隐私与开源许可

- 严禁将真实 `.env`、API Key、密码、JWT、内部域名、数据库文件、日志或用户上传媒体提交到 Git；测试与示例仅使用占位符（如 `example.com`）与独立 fixture。
- 发现安全漏洞请参照 [SECURITY.md](SECURITY.md) 私下报告，切勿在公开 Issue 披露细节。
- 提交到本仓库的原创贡献默认按 [MIT License](LICENSE) 授权；引入或更换第三方依赖/素材时，请遵守并在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 中如实声明原始许可。
