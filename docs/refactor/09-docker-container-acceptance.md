# Docker 容器验收交付记录

> 历史阶段记录：下文描述当时的实现与验证，不是当前环境或发布状态。当前功能见[功能状态](../features.md)，正式发布见[v1.0.0 记录](11-first-release.md)；凭据、账号、目录与测试数字不能跨阶段套用。


## 结论

用户启动 Docker Desktop 后，本项目完成了本机 **Linux/amd64 真实容器验收**。应用与独立更新器镜像实际构建，安装器在全新 Linux 数据卷初始化，升级/回滚实际替换容器并执行 SQLite 快照和迁移预演，最后通过 Docker 自带 HEALTHCHECK 与浏览器检查。

这替代了上一份记录中的“Docker引擎不可用”阻塞。**不等于已经发布到 GitHub/GHCR，也不等于目标生产服务器已验收。** GitHub版本目录及GHCR来源通过测试专用适配器替换为本机临时镜像仓库；该替身不会进入生产镜像，生产信任规则没有被放宽。

## 环境与隔离

- Docker Desktop 4.82.0；Engine 29.6.1；Linux/amd64。
- 容器内实测 Node v22.23.2；没有替换 Windows 系统 Node。
- 唯一测试项目：aip-accept-20260907-1e1f81b32c7e。
- 数据卷：aip-accept-20260907-1e1f81b32c7e-data。
- 临时镜像仓库数据卷：aip-accept-20260907-1e1f81b32c7e-registry-data。
- 测试安装目录（Docker Linux虚拟机内）：/var/lib/docker/volumes/aip-accept-20260907-1e1f81b32c7e-data/_data/install。
- 测试库：上述目录下 data/app.db；全部为本次新建测试数据。
- 镜像仓库只发布到127.0.0.1；web app不挂载Docker socket，updater无宿主机发布端口。
- 使用生产Compose网络结构和测试专用Node出站守卫：仅允许app/updater控制通信及容器内健康探针，不请求模型。一次性镜像/迁移辅助容器使用network none。
- 验收前的 sub2api、sub2api-redis、sub2api-postgres、chatgpt2api 共4个容器均处于停止状态；验收后逐项比较ID、镜像、状态、启停时间，完全一致。没有启动、停止或修改它们。
- 所有本次测试服务已停止，卷、数据库、备份和镜像保留；没有执行prune、down -v或删除数据卷。

## 实际通过的场景

1. 从真实源码构建应用及更新器，按审查过的逐包安装策略准备Prisma/esbuild，不全局放行脚本。
2. 使用随机新秘密初始化全新SQLite，真实管理员登录，上传一份私有1×1 PNG测试素材。
3. 验收版本0.0.1→0.0.2：只替换app，updater容器身份不变；页面静态资源切换，原登录会话、素材数据库记录、原图SHA256及匿名访问拒绝均保持。
4. 0.0.2→0.0.1兼容回滚：没有恢复旧数据库，素材记录与原始字节保持；随后再次升级0.0.2。
5. 显式健康故障镜像0.0.3：真实健康接口返回503，维护期间业务写入返回503。
6. 在健康门禁阶段重启本次测试updater：恢复为interrupted状态，维护锁仍保持，app没有被自动再次替换；明确回滚至0.0.2后恢复。
7. 0.0.4包含一个仅在测试镜像内新增的迁移：实际迁移成功，旧素材不变；跨数据库结构回滚请求被拒绝（ROLLBACK_UNSAFE）。
8. 完成并保留 **6 份 SQLite 升级快照**；准确核查机器令牌UID/GID1000、0440权限及维护锁已解除。
9. Docker自身HEALTHCHECK实际达到healthy，重启后再次用真实API验证0.0.4私有数据。
10. 浏览器实际登录生产构建，查看保留素材，打开版本页并点击检查更新；页面正确显示测试版本、完整阶段日志、跨结构回滚禁用和“LOCAL ACCEPTANCE FIXTURE ONLY”。之后退出测试账号、关闭测试页面并停止测试服务。

版本0.0.1～0.0.4、四十个0的修订号及acceptance/local-fixture仓库名**只用于测试**，没有创建对应Git标签或远程Release。测试PNG是上传素材，不是AI生成结果；本轮真实模型调用次数为0。

## 本轮发现并修复

### 生产安装器

真实最小权限安装暴露了父目录先chown的问题：data变成UID1000、0700后，仅有CHOWN能力的初始化进程无法再访问子目录。已将 deploy/setup.cjs 改为子目录先处理、父目录最后处理。新增权限模拟回归先失败后通过，并通过真实Linux安装器和POSIX检查。

第一次失败的测试安装没有被删除或覆盖，保留在 install-before-permission-fix；确认没有业务数据库后才创建新的测试安装。没有通过增加更新器宿主权限来绕过问题。

### 验收与发布隔离

- 补齐SQLite/SQLite3 WAL、SHM、journal旁文件的Git/镜像忽略和快照过滤。
- 检查精确本机Docker端点、项目名、安装路径、容器标签与原容器ID，拒绝远程管道或其他项目。
- 修正测试守卫误拦容器自身健康探针的问题；仍禁止其他模型/外部TCP请求。
- 日志读取或写入失败不再跳过安全停止；仅处理归属已核实的测试服务，先停止updater。
- 备份目录使用UID1000只读检查，控制记录由UID0/GID1000读取，不为了取证扩大权限。

本轮没有改写业务迁移SQL、依赖版本、锁文件或真实本地环境；没有操作生产和WSL集成。

## 测试证据

- Windows完整tooling：384通过，0失败，1项POSIX检查在Windows跳过。
- 同一安装器检查在真实Linux容器运行：7通过，0跳过，覆盖上述POSIX项。
- 最后边界/网络/清理/安装器定向回归：31通过，1项Windows平台跳过；没有失败。
- 应用前后端与更新器均完成实际Docker镜像构建。此前后端887、前端641、foundation81是上一轮完整回归，本轮没有将它们冒充重新执行的结果。
- 相关工具全量日志：.local/test-runs/2026-09-07T17-28-11-080Z-17512/。
- 完整容器证据根目录：.local/docker-acceptance/aip-accept-20260907-1e1f81b32c7e/。
  - run.json：步骤、图片校验、健康、浏览器及原容器前后对比。
  - source-snapshot.json：383个源码文件及字节校验；仅在副本中规范SQL行尾。
  - build-app.log、build-updater.log、build-installer-fix.log及各variant日志。
  - updater-evidence.json：真实Docker命令、状态和6份备份目录。
  - linux-permission-tests.log：真实POSIX检查。
  - browser-assets.png、browser-updates.png：真实浏览器截图。

## 仍需用户确认

1. 实际服务器系统、CPU架构、Docker/Compose状态、独立部署目录、域名/HTTPS入口和端口。
2. 首个正式版本号、GitHub目标分支以及提交/推送执行意图。当前仍为原有未提交分支，没有commit/push/tag/Release。
3. 私有GitHub/GHCR拉取凭证在服务器私下配置；不在聊天提供密码、令牌或SSH私钥。
4. 真正的Actions执行、GHCR私有镜像拉取和目标服务器首装/升级验收。此次没有连接该服务器，不能由本机结果替代。

当前生产发布配置仅linux/amd64。整个产品尚未完成的精修、全套生成、审核/导出等业务范围，不因本次Docker链路验证而自动变成已完成。
