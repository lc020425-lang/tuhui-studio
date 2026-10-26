# Agent 运行时集成验收

这两个脚本在真实 PostgreSQL、Redis 和 BullMQ Worker 上运行；上游模型由 agent-workflow.cjs 内本机 HTTP fixture 提供，不需要真实供应商密钥。

运行前创建专用空数据库（名称须以 tuhui_agent_verify_ 开头），并提供独立 Redis。不要使用当前业务数据库或业务队列。先执行 prisma migrate deploy 与 npm run build。

环境变量：

- DATABASE_URL：上述验证库，脚本主动校验名称前缀。
- REDIS_URL：独立 Redis 地址，不与业务队列共用。
- JWT_SECRET / API_CONFIG_ENCRYPTION_KEY：本次测试专用随机值；不要复制真实凭据到代码。
- LOG_TO_FILES=false、NODE_ENV=test、TZ=Asia/Shanghai。
- AGENT_VERIFY_REPORT：运行时结果 JSON 的绝对路径，建议文件名 stage-c-integration.json；工作流脚本将其改为 stage-d-workflow.json。
- 可选 AGENT_REDIS_TEST_CONTAINER 与 AGENT_TEST_DOCKER：仅用于 Redis 停机验收。容器必须带 codex.task=agent-framework-20261025 标签，脚本先检查标签再停止/启动。固定发布宿主端口，避免动态端口在重启时改变。

从 backend 目录依次运行：

~~~powershell
node tests/integration/agent-runtime.cjs
node tests/integration/agent-workflow.cjs
~~~

runtime 检查事务幂等、归属、跨进程取消和租约恢复，提供专用容器时还检查 Redis 停机。workflow 启动真实 BullMQ Worker、认证路由和本地上游，检查文本/图片解耦、任务幂等、断连、保活、关联修复、取消和额度行为。

脚本会保留验证库中的测试记录供查看；再次运行时使用新的用户/会话，旧的 isolated fixture 配置会停用。运行结束后由调用方清理自己创建的数据库、Redis 容器和临时媒体。真实付费供应商验收单独进行，不能把本机 fixture 当作供应商通过。
