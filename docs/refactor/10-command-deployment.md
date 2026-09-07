# 统一部署命令交付记录

## 本轮范围与发布授权

用户明确授权本地验证、提交和GitHub推送。本轮在 codex/command-deployment 分支交付，不覆盖main，不自动创建正式版本tag或Release。服务器连接已获许可，但目标宿主机入口仍未明确；没有据Hermes运行环境推断目标，也没有连接生产服务器。

## 新入口

- deploy.sh：doctor、install、status、check、update、logs、rollback。
- deploy/commands/prepare.cjs：发布清单、镜像身份、宿主机路径映射和安装配置校验；不把.env当shell执行。
- deploy/commands/initialize.cjs：新安装初始化、端口/来源设置、显式凭证导入、安装后的命令文件复制。
- deploy/updater/cli.cjs：使用独立更新器API，明确版本确认、单次发送、按同一操作ID等待，失败不重放。
- scripts/release/package-deploy.cjs：14个明确允许的运行文件和同版本manifest，生成部署包与SHA256SUMS。
- README.md、docs/release/command-deployment.md：可复制命令、私有认证和待正式发布说明。
- release.yml：在原有验证/防覆盖门禁之后打包，并随正式Release附带部署包和校验和。

服务器不需安装Node/npm。需要已有Linux/amd64、rootful Docker、Compose与Bash；脚本不安装软件、不启动daemon、不改防火墙、不操作其他项目。默认只绑定127.0.0.1:3001。没有正式Release时安装必须失败并给出明确提示，不能用测试镜像冒充已发布版本。

## 本轮安全修正

1. sudo调用者可能以UID1000持有0600凭证。先验证原始路径、祖先、硬链接及模式，在已验证的私有工作目录复制为root所有的0600文件，再给受限助手只读挂载。不放宽用户原文件权限。
2. 不接受全局.docker目录、SSH/.env/私钥作为发布凭证。Docker预检和公共引导使用空的独立客户端配置；后续只复制ghcr.io认证到本项目。
3. CLI对“维护前拉取/验证失败且recoveryRequired=false”允许重新检查后明确重试；仍保留失败日志，不自动重发请求。活动或恢复状态不明确时继续拒绝。
4. 发行包、初始化复制及Bash入口统一使用14文件明确清单，不递归收集工作区或私有文件。

## 验证

- 完整应用回归：后端887通过（12项默认跳过），前端641通过，foundation81通过（与前者部分重叠）；前后端生产构建通过。
- 完整回归证据：.local/test-runs/2026-09-07T19-22-47-031Z-31228/。
- CLI最新定向回归158通过，包含真实状态机的内存传输测试和维护前失败重试。
- 部署包测试54通过、4个Windows文件链接用例跳过；目录联接/硬链接和真实项目打包已验证。
- Bash入口、输入文件、初始化及命令确认测试通过；最终工具套件结果见本机后续测试日志。
- 真实Linux/Docker命令式安装：aip-cli-c852dbae2714。
  - 从新构建的CLI/安装器镜像执行真正的deploy.sh install。
  - 原始凭证为UID1000、0600，模拟sudo调用者并验证root暂存路径。
  - 执行安装后复制的入口status、logs。
  - 再次install被拒绝，没有reset或覆盖。
  - 测试服务均停止，测试前原有容器基线保持一致。
  - 证据目录：.local/command-deployment/aip-cli-c852dbae2714/。

测试只对新建、明确标记的本地资源执行。镜像来源在测试传输边界映射为loopback仓库；不是实时GitHub/GHCR发布或私有认证验收。示例凭证和0.0.x版本只用于测试，没有模型调用，没有读取生产配置或数据库。测试数据保留，不删除卷。

## 后续

提交及推送结果以聊天中核对的本地/远程commit SHA为准。首次正式版本号、实际Actions运行、GHCR包权限和目标服务器部署还需对应确认；提交源码并不等于已经发布了可安装的正式镜像。
