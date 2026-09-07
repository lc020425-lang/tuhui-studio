# GitHub → GHCR → Docker 安全更新

本说明对应本地新增的发布/更新链路，不代表已部署或已发布。当前 Windows 开发目录保持原样；生产是 Linux 单实例 SQLite + Docker Compose。生产更新是短暂停机替换 app 镜像，不是 Vite 热更新，不承诺零停机。

## 1. 已实现的链路

1. 日常 push / PR 仅执行验证；正式稳定标签 vX.Y.Z 走发布流水线。
2. 发布流水线先验证同一源代码，再构建 app / updater 镜像到 GHCR，并将固定 SHA256 摘要、Git 提交、构建时间、迁移指纹、数据兼容代号写入 release-manifest.json。
3. 首次安装用发布清单生成独立部署目录。此处不读取 Windows 本地 .env、测试库或 sub2api 配置。
4. 管理员进入「版本更新」检查 GitHub 正式发布，阅读说明并明确确认升级。浏览器不接收注册表/GitHub令牌、Docker路径或执行命令。
5. 独立更新器拉取固定摘要 → 比对镜像内元数据 → 维护排空 → SQLite一致性快照 → 无网络隔离副本迁移预演 → 只替换本项目 app → 核对版本和健康 → 解除维护。
6. 操作日志保存在部署目录 control/current.json；只记录预设阶段消息，不转发 Docker 输出、环境变量或令牌。

本地未配置独立更新器时，后台明确显示“未配置”，不会把开发代码标成正式发布，也不会展示虚假的最新版本。

## 2. 发布前要做什么

- 审核并自行提交本地变更；本轮不自动 commit、push、打标签或创建 Release。
- 所有真实环境、数据库、上传物、日志、测试证据和秘密均留在 Git 外。不要上传整个开发目录或本地数据库。
- 在 GitHub 确认 Actions 有所需的包/发布写入权限；私有 GHCR 包访问与仓库访问是两套权限。
- 使用尚未发布的稳定版本号；不要重打/移动已有标签，不用可变 latest 作为部署依据。
- 后续迁移只能新增，不能改写已发布 migration.sql。新增 .gitattributes 固定未来检出的 SQL 行尾，并对仓库历史上原本以 CRLF 提交的单个迁移保持原字节：20260822120000_remove_sales_analysis（SHA256：40658adf5bc1f0da5150b387349eb9cae3fb9e2078874ede7d8f41ccdc6c708f）。CI只允许这个精确历史例外，不改写其SQL，不修改正在使用的本地数据库或迁移记录。
- release/compatibility.json 的 dataEpoch 是发布者对业务数据兼容性的声明。即使 SQL 不变，若新状态值/数据语义使旧代码无法安全读取，也必须递增。自动回滚必须同时满足 dataEpoch 与迁移指纹完全一致；两个值相等仍不替代每次发布的回归验证。
- 正式生产镜像来自 CI 的干净源代码检出，不把 Windows 脏工作区构建当成已发布版本。

## 3. 首次服务器安装前提

需要你提供或确认（不需要在聊天里粘贴密码）：
- Linux 发行版、CPU架构；当前流水线仅发布 linux/amd64，ARM64 须另行验证并增加构建后使用。rootful Docker Engine 与 Compose 已可用。
- 独立空部署父目录、端口、域名/HTTPS反向代理方案。
- GitHub仓库，以及私有仓库/镜像是否需要只读凭证。
- 首个已验证的 release-manifest.json 和其中的两个固定摘要镜像。

本工具不安装 Docker/Node，不改防火墙、不修 WSL，不访问宝塔生产配置。已有部署目录必须先确认用途；安装器遇到已存在目录直接拒绝，即使目录为空也不覆盖。若已有旧版生产数据库，必须单独制定迁移接管方案，不能使用首次安装命令顶替。

### 安装器（两种方式，只选择一种）

如果服务器已有 Node22/24，可在发布源代码目录运行：

~~~bash
node deploy/setup.cjs --directory /opt/ai-drawing/app --manifest /安全位置/release-manifest.json
~~~

路径只是例子：父目录须事先由你创建、专属于本项目，目标 app 目录必须不存在。必须由 root 执行首次准备，以明确配置应用 UID1000 和更新器 UID0/GID1000 的最小文件读取权限。命令只创建文件，不启动 Docker、不联网、不回显秘密。

服务器没有 Node 时可使用清单中的 updater 固定摘要镜像来运行同一安装器，不需要安装系统 Node。先在你确认的独立父目录下挂载；不要给安装器整个 / 或其他项目目录的写权限。命令中的镜像参数应私下从已核实的清单取值：

~~~bash
docker run --rm --network none --read-only --user 0:0 \
  --mount type=bind,src=/opt/ai-drawing,dst=/opt/ai-drawing \
  --mount type=bind,src=/安全位置/release-manifest.json,dst=/release-manifest.json,readonly \
  --entrypoint node "$UPDATER_DIGEST_IMAGE" /installer/setup.cjs \
  --directory /opt/ai-drawing/app --manifest /release-manifest.json
~~~

安装器已在本机 Docker Desktop 的全新 Linux/amd64 卷中实跑验收，记录见 docs/refactor/09-docker-container-acceptance.md；目标服务器及真实私有镜像拉取仍需单独验收，不得对已有数据目录直接试运行。

### 生成的私有目录

~~~text
/opt/ai-drawing/app/
  compose.yaml
  install.env                     # 项目名、域名、端口、固定摘要，不放令牌
  secrets/app.env                 # 初始管理员密码、JWT、API配置加密密钥
  secrets/update-token            # 机器间认证，应用只读
  secrets/github-token            # 私有仓库只读令牌，私下填写
  secrets/registry/config.json     # GHCR凭证，不上传Git
  control/current.json           # 当前版本、上一版本、持久操作状态
  control/image.override.json    # 更新器维护的实际app镜像；所有Compose命令必须带上
  control/maintenance.lock       # 更新中才存在；不要擅自删除
  data/app.db
  data/uploads/                  # 包括正式资产和生成结果
  data/videos/
  data/logs/
  data/backups/<operation-id>/app.db
  data/backups/<operation-id>/snapshot.json
~~~

生成的 secrets/app.env 是初始管理员登录信息唯一来源，请通过服务器上的安全编辑方式私下查看/更换，不贴到聊天或公开日志。JWT/API配置加密密钥以后必须一直保留；升级不重新生成密钥。更换加密密钥会使现有模型配置无法解密。

### 私有仓库/镜像认证

- secrets/github-token：授予目标仓库读取 Release/内容的最小权限；不授予仓库写权限。公有仓库可保持空文件。
- GHCR：用仅需拉取权限的凭证和 Docker --config 指向本项目 secrets/registry。采用 docker login ghcr.io --password-stdin，秘密通过受保护的交互/管道输入，不把实际值放在命令参数、文档或截图。
- 首次拉取时使用同一个 DOCKER_CONFIG；不要改全局 Docker 认证文件，不读取其他项目凭证。
- GitHub令牌目前在 updater 启动时加载；后续更换应在无活动升级时只重建 updater，不触碰 sub2api。

### 首次启动和日常运维

进入生成的目录，在完成配置并检查端口后，显式带上两个 Compose 文件：

~~~bash
DOCKER_CONFIG="$PWD/secrets/registry" docker compose --env-file install.env \
  -f compose.yaml -f control/image.override.json up -d

docker compose --env-file install.env -f compose.yaml -f control/image.override.json ps
docker compose --env-file install.env -f compose.yaml -f control/image.override.json logs --tail 100 app updater
~~~

模板仅发布 127.0.0.1:3001。域名与HTTPS由你已有的反向代理转发，不自动修改防火墙。不同端口请改 install.env 的 APP_PORT；不要和 sub2api 端口冲突。不要直接用开发 compose.yaml，也不要只传 compose.yaml：那会遗漏持久镜像覆盖文件，导致意外回到首次安装镜像。

需要停止本项目时，用上述相同两个文件对 app/updater 执行 stop；不要 down -v、prune，也不要操作其他项目或数据卷。

## 4. 维护、排空、备份、失败处理

- 只支持一个 app 和一个 updater。自动化会检查本项目实例数量，不会全机处理容器。
- 维护期间拒绝业务写入，停止领取新的持久任务；已经发起或结果不确定的模型调用不能当作完成。超时仍有阻塞就保持维护，拒绝替换。
- 新镜像启动时保留共享维护锁，不能抢任务。HTTP健康和版本匹配后才恢复写入。
- SQLite通过sqlite3在线备份接口生成新一致性文件，校验迁移历史与完整性，不直接复制可能有WAL的运行库。快照当前上限128MiB；预演/tmp限制512MiB。超限或磁盘不足需单独审核的手工升级。
- 快照包括SQLite（含加密配置），不打包上传图片/视频；媒体保留在同一data目录。它是升级前快照，不是全站灾备。服务器仍须另建覆盖媒体和secret文件的加密离线备份策略，本工具不自动删除备份。
- 预演用目标固定摘要镜像，--network none，原快照只读，仅在一次性副本上执行 migrate deploy。失败/回滚过的迁移、已改写历史SQL、未知迁移、历史缺口均拒绝。
- 替换时只执行同一Compose项目的app，--no-deps，不替换更新器自身，不动其他容器或数据卷。
- 任一步出现未知情况会保留日志/备份/维护；更新器重启不会重放上次命令。
- 兼容回滚只改镜像，保留当前数据库与所有新业务数据。绝不自动恢复旧数据库快照。
- 若更新跨迁移/数据代号且失败，新旧数据语义不再可证安全：后台拒绝回退。必须由管理员独立确认数据范围、备份时间点、后续业务写入和恢复步骤；本工具没有“强制恢复”“清库重试”入口。
- 若新app完全不可访问，后台页面可能也无法访问；受限更新器不发布额外公网端口。需要通过服务器日志定位，不承诺网页始终可操作。

## 5. 权限与剩余边界

独立更新器仍是高信任组件：持有Docker socket等同于可控制宿主机的强权限。只把接口写成白名单不等于Docker本身给了它项目级授权。模板不向主应用挂载socket；更新器无宿主机发布端口，只接受机器令牌和固定版本参数，不接收任意URL、镜像路径、shell命令。

当前业务管理员通过后端触发操作，不会直接获得机器凭证；但被完全攻陷的应用可能滥用它被允许的更新操作，运维应控制管理员账户、镜像发布权限与主机访问。升级器自身更新需要单独审核并在空闲时显式替换，不能一边处理app一边升级控制平面。

## 6. 本地验收范围

历史实现结果见 docs/refactor/08-release-updates.md；后续真实容器验收与日志见 docs/refactor/09-docker-container-acceptance.md。单元/接口/界面/SQLite文件测试不等于Docker端到端验收，也不等于首次生产迁移验收。在Docker测试通过、首次正式发布完成、服务器参数确认前，不应把本项目称为已上线或全产品生产就绪。
