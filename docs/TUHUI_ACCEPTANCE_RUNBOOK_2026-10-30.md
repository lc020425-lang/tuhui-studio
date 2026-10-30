# 图绘 TUHUI 验收操作手册（2026-10-30 修订）

> 代码基线：`b992b4594917ef68a9bf97a03adf911aff481522`；核查开始时 HEAD：`a85ce54ac7a39e1210d0f76ea73bf75b10da27aa`。
> 本手册是验收流程，不是通过证明。每次记录源码、镜像、工具版本、完整日志和退出码；历史通过数字不能替代本次执行。
> 范围：本机只读核查。业务代码、数据库、队列和部署配置保持原状；允许在独立目录写日志、临时构建及一次性测试容器。

## 1. 范围与结论边界

架构为 React/Vite、Express/Prisma、PostgreSQL、Redis 和独立图片 Worker。Compose 定义五个服务，其中 `migrate` 是一次性迁移门禁，成功退出 0；长期运行的是 app、worker、postgres、redis 四个服务。

本手册检查运行时、源码与产物对应关系、迁移、前后端测试和安全门禁。真实付费供应商链路、独立测试库集成、负载、多实例、备份恢复、updater 回退及公网 HTTPS 未执行时均写“未验证”。即使下列单元测试通过，也不能据此承诺真实模型或生产环境可用。

检查采用三种结果：**通过 / 失败 / 未验证（缺工具或证据）**。必需项失败或未验证时，整体不写“全绿”或“可放行”。

## 2. 初始化、源码锚点与依赖

以下可执行示例使用 **PowerShell 7**，适用于当前 Windows/Docker Desktop 主机；不要直接粘贴到 Git Bash。Git Bash 执行容器绝对路径时另需处理 MSYS 路径转换。

```powershell
$ErrorActionPreference = 'Stop'
$PROJ = 'E:\workbuddyai-work\tuhui\ai-drawing-platform'
$OUT = Join-Path 'C:\Users\33008\Documents\Codex\2026-10-29\http-127-0-0-1-3001\work' ('acceptance-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
$NODE = 'C:\Users\33008\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
$CACHE = Join-Path $PROJ '.verify-full-20261029\linux-verify\backend'
$NM = Join-Path $CACHE 'node_modules'
function Check-Exit([string]$Step) {
    if ($LASTEXITCODE -ne 0) { throw "$Step failed: exit=$LASTEXITCODE" }
}
Set-Location -LiteralPath $PROJ
New-Item -ItemType Directory -Path $OUT | Out-Null
if (!(Test-Path -LiteralPath $NODE) -or !(Test-Path -LiteralPath $NM)) { throw '先指定已有的 Node 与 Linux 依赖路径，不自动安装或下载。' }
git rev-parse HEAD
Check-Exit 'git revision'
git status --porcelain | Tee-Object -FilePath (Join-Path $OUT 'git-status-start.txt')
git merge-base --is-ancestor b992b45 HEAD
Check-Exit 'code baseline ancestry'
git diff --name-only b992b45 HEAD -- backend frontend security scripts .github compose.yaml Dockerfile
Check-Exit 'changes since code baseline'
& $NODE --version
Check-Exit 'host node'
docker compose config --quiet
Check-Exit 'compose configuration'
```

验收开始时记录全部工作区差异。正式固定提交验收要求代码、测试、锁文件和安全配置可追溯；后续代码提交不是因为“最近两条 log 没有 b992b45”就失败，但必须重新确认目标和测试基线。不要自行提交、reset 或丢弃他人的修改。本轮开始工作区干净，结束时本手册的授权修订单独列出。

Linux 依赖必须是 Linux 原生版本，且缓存的 `package-lock.json` 与当前后端锁文件一致（允许 CRLF/LF 差异）。只找到目录或版本号不等于依赖有效。本机缓存的 Prisma Client **缺少现行分支字段**，§6 会在临时层重新生成；不要修改缓存原件或复用旧 Client 作为最终验收环境。

```powershell
$lockNow = [IO.File]::ReadAllText((Join-Path $PROJ 'backend/package-lock.json')).Replace("`r`n", "`n")
$lockCached = [IO.File]::ReadAllText((Join-Path $CACHE 'package-lock.json')).Replace("`r`n", "`n")
if ($lockNow -ne $lockCached) { throw 'Linux 依赖缓存与目标锁文件不符。' }
```

下载条件、WSL 可用性和缓存大小均是机器状态，不作为永久事实。本次优先复用已有镜像与依赖；资源缺失记“未验证”，不自动下载或调整系统权限。

## 3. 运行时健康与鉴权

```powershell
docker compose ps --all --format 'table {{.Service}}\t{{.State}}\t{{.Status}}\t{{.Image}}'
Check-Exit 'compose services'
$APP = (docker compose ps -q app).Trim()
Check-Exit 'app container'
$WORKER = (docker compose ps -q worker).Trim()
Check-Exit 'worker container'
if (!$APP -or !$WORKER) { throw 'app 或 worker 未运行。' }
$IMAGE = (docker inspect $APP --format '{{.Image}}').Trim()
Check-Exit 'app image'
$WORKER_IMAGE = (docker inspect $WORKER --format '{{.Image}}').Trim()
Check-Exit 'worker image'
docker compose exec -T app node -e 'fetch("http://127.0.0.1:3001/api/health").then(async r=>{const s=await r.json();console.log(JSON.stringify({http:r.status,...s}));if(!r.ok||s.degraded||s.database!=="ok"||s.redis!=="ok"||s.worker!=="ok"||!(s.workers>=1))process.exitCode=1;}).catch(e=>{console.error(e.message);process.exitCode=1;})'
Check-Exit 'runtime health'
docker compose exec -T worker node dist/scripts/worker-health.js
Check-Exit 'worker health'
```

四个长期服务应为 healthy；`migrate` 成功退出与 healthy 是不同状态。`active`/`queued` 大于 0 表示有工作，不自动等于不健康；它们必须为 0 的条件用于维护或部署前的排空，不是普通只读健康门槛。

匿名 HTTP 预期必须按端点区分：

| 端点 | 当前预期 | 能证明什么 |
| --- | --- | --- |
| `/`、`/workspace`、`/agent`、`/admin/dashboard` | 200，HTML | 只说明 SPA 外壳可取得，不证明登录、脚本、权限或生成成功 |
| `/api/config/site` | 200，JSON | 公开站点配置可读 |
| `/api/health`、`/api/tasks` | 宿主匿名 401 | 这些受保护接口拒绝未登录请求；容器内 loopback 健康探针除外 |
| `/api/not-a-real-endpoint` | 404，JSON | 未定义接口，不应要求它返回 401 |

```powershell
foreach ($path in @('/', '/workspace', '/agent', '/admin/dashboard', '/api/config/site', '/api/health', '/api/tasks', '/api/not-a-real-endpoint')) {
    $response = Invoke-WebRequest -Uri ('http://127.0.0.1:3001' + $path) -SkipHttpErrorCheck
    [pscustomobject]@{ path=$path; status=[int]$response.StatusCode; contentType=$response.Headers['Content-Type'] -join '' }
}
```

页面功能验收另需在已登录浏览器逐页查看：加载完成、无脚本异常、关键读取请求成功，并核对普通用户与管理员权限。不要把路由统一返回 HTML 200 当作这一步已经完成。

## 4. app/worker 一致性与源码对应关系

本机当前为单 API、单 Worker。记录完整镜像 ID；本次目标部署要求两者相同，不使用截断 ID 作为机器判定依据。

```powershell
[pscustomobject]@{app=$IMAGE;worker=$WORKER_IMAGE}
if ($IMAGE -ne $WORKER_IMAGE) { throw '镜像不一致，记录差异并停止放行；只读验收不自动重建服务。' }
$hashCode = 'const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");const root="/app/backend/dist",h=crypto.createHash("sha256");function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const f=path.join(d,e.name);if(e.isDirectory())walk(f);else if(e.isFile()){h.update(path.relative(root,f));h.update(fs.readFileSync(f));}}}walk(root);console.log(h.digest("hex"));'
$appHash = docker compose exec -T app node -e $hashCode
Check-Exit 'app dist fingerprint'
$workerHash = docker compose exec -T worker node -e $hashCode
Check-Exit 'worker dist fingerprint'
if ($appHash -ne $workerHash) { throw '运行中的后端文件不一致。' }
[pscustomobject]@{app=$appHash;worker=$workerHash} | ConvertTo-Json | Set-Content (Join-Path $OUT 'runtime-fingerprints.json')
```

指纹只与**同一算法**的结果比较，不能把 Node 算法与 `find | sha256sum | sha256sum` 的值混用，也不使用带 `...` 的不完整摘要。

app 与 worker 相同，只能说明两者一致，不能证明它们就是目标源码。优先使用受信构建记录、镜像 revision 和产物清单；当前健康信息为 `revision=unknown`，因此需要补充产物对照：

```powershell
& $NODE backend/node_modules/typescript/bin/tsc --project backend/tsconfig.json --outDir (Join-Path $OUT 'backend-built')
Check-Exit 'backend build'
& $NODE frontend/node_modules/typescript/bin/tsc --project frontend/tsconfig.json --noEmit
Check-Exit 'frontend typecheck'
Push-Location -LiteralPath (Join-Path $PROJ 'frontend')
try {
    & $NODE node_modules/vite/bin/vite.js build --outDir (Join-Path $OUT 'frontend-built')
    Check-Exit 'frontend build'
} finally { Pop-Location }
docker cp "${APP}:/app/backend/dist/." (Join-Path $OUT 'backend-runtime')
Check-Exit 'copy backend artifact for inspection'
docker cp "${APP}:/app/frontend/dist/." (Join-Path $OUT 'frontend-runtime')
Check-Exit 'copy frontend artifact for inspection'
```

逐文件比较：后端以相对路径和 CRLF→LF 后的 JavaScript 内容对照；前端核对本次构建的 `index.html`、JS/CSS chunks 和公共资源均存在且字节一致，并单列运行目录多出的旧哈希资源。不能因多出旧文件就误称本次入口不匹配，也不能把目录不相等写成完全一致。source maps、依赖版本、构建环境等另行记录。

本轮实测：155 个后端 JavaScript 文件全部匹配；app 与 worker 的 Prisma Client 均为 5.22.0，并包含当前 AgentChatSession 的三个分支字段。本次前端构建 57 个文件在运行目录中均字节一致，但运行目录另有 98 个历史资源，目录全集不相等。没有在本次验收中清理它们。

修复部署、重新构建镜像或重建 Worker 是**另一个写操作**。发现不一致时记录并交给部署流程；本手册不直接执行 `docker compose up`、迁移或回退。

## 5. 全量数据库迁移核对（只读）

查询全部迁移，而不是只看最近两条及其时间。名称中的日期不等于执行日期；20261029 的迁移不能在 2026-10-30 继续称为“今日两条迁移”。

```powershell
$dbJson = docker compose exec -T postgres sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" PGOPTIONS="-c default_transaction_read_only=on" psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select json_agg(t order by t.migration_name) from (select migration_name, checksum, finished_at is not null as finished, rolled_back_at is not null as rolled_back from _prisma_migrations) t"'
Check-Exit 'read migration inventory'
$rows = @(($dbJson -join "`n") | ConvertFrom-Json)
$expected = @{}
Get-ChildItem -LiteralPath (Join-Path $PROJ 'backend/prisma/migrations') -Directory | ForEach-Object {
    $sql = Join-Path $_.FullName 'migration.sql'
    if (!(Test-Path -LiteralPath $sql)) { throw "迁移目录缺 SQL：$($_.Name)" }
    $expected[$_.Name] = (Get-FileHash -LiteralPath $sql -Algorithm SHA256).Hash.ToLowerInvariant()
}
$applied = @($rows | Where-Object { $_.finished -and !$_.rolled_back })
if (@($rows | Where-Object { !$_.finished -and !$_.rolled_back }).Count) { throw '存在未解决的失败/未完成迁移。' }
if (@($applied | Group-Object migration_name | Where-Object Count -gt 1).Count) { throw '存在重复完成记录。' }
if ($applied.Count -ne $expected.Count) { throw '已应用迁移与源码清单数量不同，需逐项核对缺失/额外项。' }
foreach ($item in $applied) {
    if (!$expected.ContainsKey($item.migration_name) -or $expected[$item.migration_name] -ne $item.checksum) { throw "迁移不匹配：$($item.migration_name)" }
}
[pscustomobject]@{sourceCount=$expected.Count;appliedCount=$applied.Count;matched=$true}
```

本轮 19 条源码迁移与 19 条已完成、未回滚记录一致，校验和匹配。失败时保留证据，交由数据库变更流程处理，不在验收中执行 migrate/reset。

## 6. 后端完整测试：隔离 Linux 容器和当前 Prisma Client

整仓只读挂载到 `/app`，保留 `.github`、security、scripts、docs 等测试所需结构。仅挂载 src/tests 会导致 ENOENT。容器不发布端口、不挂业务数据卷、不导入真实业务环境，使用断开网络的独立命名空间；测试仅使用自身 fixture。

`$IMAGE` 使用 §3 固定的本地镜像 ID，而不是随时可变的 `:local` 标签。镜像具备本机所需的 OpenSSL/Prisma 引擎；其他镜像应先验证依赖，不能泛化为“只能用这个镜像”。

```powershell
$linuxArgs = @(
    'run', '--rm', '--pull', 'never', '--network', 'none', '--read-only',
    '--tmpfs', '/tmp:rw,nosuid,nodev,size=1g,mode=1777',
    '--tmpfs', '/app/backend/node_modules/.prisma:rw,exec,nosuid,nodev,size=256m,mode=1777',
    '--entrypoint', 'sh',
    '--mount', "type=bind,src=$PROJ,dst=/app,readonly",
    '--mount', "type=bind,src=$NM,dst=/app/backend/node_modules,readonly",
    '-e', 'TMPDIR=/tmp', '-e', 'LOG_TO_FILES=false',
    '-e', 'PRISMA_GENERATE_SKIP_AUTOINSTALL=true',
    '-e', 'DATABASE_URL=postgresql://fixture:fixture@127.0.0.1:9/tuhui_agent_verify_unit',
    '-w', '/app/backend', $IMAGE
)
$prepareClient = 'node node_modules/prisma/build/index.js generate --schema prisma/schema.prisma && node -e ''require("./node_modules/.prisma/client/libquery_engine-debian-openssl-3.0.x.so.node")'''
$backendLog = Join-Path $OUT 'backend-linux-full.log'
docker @linuxArgs -c "$prepareClient && node tests/run-safe-tests.cjs backend" 2>&1 | Tee-Object -FilePath $backendLog
Check-Exit 'backend full tests'
```

生成 Client 只写容器的 `.prisma` 临时层，不访问数据库、不改源码或依赖缓存。该临时层显式使用 `exec`，用于加载现有可信 Prisma 原生库；Docker tmpfs 默认的 noexec 会让 `.so.node` 报 `failed to map segment from shared object`。命令在正式测试前实际加载 OpenSSL 3 引擎；缺引擎时记环境未就绪，不调低测试门槛。`libssl.so.1.1`/引擎初始化错误、任何 unhandled、进程崩溃、用例超时或摘要缺失都不能记为通过。先区分环境与断言原因；复跑保留原日志，不能删除失败记录或拼接部分结果冒充一次完整通过。

通过要求：退出码 0；`failedModules/pendingModules/failed/pending/unhandled` 都为 0；实际模块数等于当前发现的全部测试文件数；有效测试数大于 0；跳过项逐项说明，不能临时增加 skip。

固定代码基线的**历史参考**为 91 文件、1428 个用例，1416 passed、12 skipped。它不是已经执行的结论；源码变动后先更新预期覆盖，不能强行沿用数字。

## 7. 跨平台与跳过用例

12 个默认 Linux 跳过项的实际组成：

| 文件 | Linux 默认跳过 | 原因及补证 |
| --- | ---: | --- |
| `accountDeletionIntegration.test.ts` | 6 | 需要独立集成 fixture，未运行即未验证 |
| `platformIntegration.test.ts` | 1 | 同上 |
| `runtimeScripts.test.ts` | 5 | Windows PowerShell 专用；在 Windows 用隔离 fixture 运行 |

Windows 补证不等于真实数据库备份恢复演练：

```powershell
& $NODE backend/tests/run-safe-tests.cjs backend tests/runtimeScripts.test.ts 2>&1 | Tee-Object -FilePath (Join-Path $OUT 'windows-runtime-scripts.log')
Check-Exit 'Windows runtime script fixtures'
```

创建符号链接的三个文件在**当前无相应权限的 Windows 环境**曾报 EPERM；不是所有 Windows 必然失败，也不能由此证明产品边界逻辑通过。Linux 完整套件已包含这些文件；如需单独诊断，复用 §6 环境：

```powershell
docker @linuxArgs -c "$prepareClient && node tests/run-safe-tests.cjs backend tests/backendStorageBoundaries.test.ts tests/videoStorageSecurity.test.ts tests/releaseMetadata.test.ts" 2>&1 | Tee-Object -FilePath (Join-Path $OUT 'linux-symlink-tests.log')
Check-Exit 'Linux symlink/storage tests'
```

基线参考是 3 文件、37 用例、0 skipped；不要将单独补跑的 37 条再加到完整套件计数。测试中的 15 秒类型检查超时同样是真实失败；可减少同时运行的编译工作或调整隔离环境后原样复跑，不为获得绿灯修改测试断言、skip 或超时配置。

更完整的验证还包括 `backend/tests/run-foundation.cjs` 与 `backend/tests/integration/run-isolated.cjs`。它们涉及独立 fixture/数据库/Redis，按 CI 和 [集成说明](../backend/tests/integration/README.md)另行准备；本轮未执行，不与默认单元套件混称。

## 8. 前端完整测试与页面行为

```powershell
& $NODE frontend/tests/run-safe-tests.cjs 2>&1 | Tee-Object -FilePath (Join-Path $OUT 'frontend-full.log')
Check-Exit 'frontend full tests'
```

runner 默认就是 frontend，末尾不要额外传 `frontend`，否则会被当成文件过滤器。通过门槛同 §6，固定基线参考为 61 文件、588/588、0 skipped。

§4 的构建/类型检查和本节测试目的不同，均需保留结果。前端测试通过不能替代已登录浏览器验收或真实供应商调用。

## 9. 安全门禁：历史报告不能给新源码放行

### 9.1 本轮已经确认的证据缺口

`.verify-full-20261029/security-locked-j4medv5u/reports/scan/` 中的 `success=true / findings=97 / reviewed=97 / scanned_files=638` 只描述其旁边的 `source/` 快照。

与当前目标源码对照（只归一化 CRLF/LF）后，有 **56 个已扫描文件内容变化**，另有新代码不在那份快照中，包括 Agent 分支服务、行内编辑组件及新测试。当前 `security/reviewed-findings.json` 有 91 条记录，其中 **36 条的源码或 supporting guards 指纹不匹配**。这表示旧认可不能直接复用，并不等于发现 36 个已确认漏洞。

因此 G 门禁目前是**未验证，需要针对目标源码重新扫描和复核**。不要修改 baseline 来追求历史的 97/97，也不要用旧 status.json 作为本次通过证据。[安全检查](SECURITY_CHECKS.md)中的缓存计数也以实际 JSON 与目标源码为准。

### 9.2 可离线复现的 Semgrep 流程

先固定完整目标源码快照（可用 `git archive` 导出已提交目标），不要在带多份 `.verify-*` 工作快照的开发目录上直接全量扫描：runner 使用 `--no-git-ignore`，未排除的本机副本会污染扫描范围。缺失文件或未提交代码必须纳入明确的快照清单。

```powershell
$SCAN_SOURCE = Join-Path $OUT 'scan-source'
$SCAN_REPORTS = Join-Path $OUT 'semgrep'
New-Item -ItemType Directory -Path $SCAN_SOURCE, $SCAN_REPORTS | Out-Null
$scanCommit = (git rev-parse HEAD).Trim()
Check-Exit 'security source commit'
$scanArchive = Join-Path $OUT 'scan-source.tar'
git archive --format=tar "--output=$scanArchive" $scanCommit
Check-Exit 'export full source'
tar -xf (Join-Path $OUT 'scan-source.tar') -C $SCAN_SOURCE
Check-Exit 'extract source snapshot'
$RULE_ARCHIVE = '请替换为本机固定规则归档的完整路径'
if (!(Test-Path -LiteralPath $RULE_ARCHIVE -PathType Leaf)) { throw '缺少离线规则归档：本轮安全项保持未验证。' }
$lock = Get-Content -LiteralPath (Join-Path $SCAN_SOURCE 'security/semgrep-lock.json') -Raw | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $RULE_ARCHIVE -Algorithm SHA256).Hash.ToLowerInvariant() -ne $lock.archive_sha256) { throw '规则归档校验失败。' }
$semgrepImage = (docker image inspect semgrep/semgrep:1.182.1 --format '{{.Id}}').Trim()
Check-Exit 'local pinned scanner image'
$scanArgs = @(
    'run', '--rm', '--pull', 'never', '--network', 'none', '--read-only',
    '--tmpfs', '/tmp:rw,nosuid,nodev,size=1g,mode=1777', '--entrypoint', 'python',
    '--mount', "type=bind,src=$SCAN_SOURCE,dst=/src,readonly",
    '--mount', "type=bind,src=$SCAN_REPORTS,dst=/src/security-reports",
    '--mount', "type=bind,src=$RULE_ARCHIVE,dst=/rules.tar.gz,readonly",
    '-e', 'HOME=/tmp', '-e', 'SEMGREP_ENABLE_VERSION_CHECK=0', '-e', 'SEMGREP_SEND_METRICS=off',
    '-w', '/src', $semgrepImage
)
docker @scanArgs security/run_semgrep.py --self-test --rules-archive /rules.tar.gz 2>&1 | Tee-Object -FilePath (Join-Path $OUT 'semgrep-self-test.log')
Check-Exit 'security gate self-test'
docker @scanArgs security/run_semgrep.py --rules-archive /rules.tar.gz 2>&1 | Tee-Object -FilePath (Join-Path $OUT 'semgrep-scan.log')
Check-Exit 'current source security scan'
```

`run_semgrep.py` 的输出固定为源码根下的 `security-reports`，所以源码只读挂载时必须另挂可写报告目录。脚本没有 `--output` 参数；`--self-test` 是门禁自检，不代替真实项目扫描。上述扫描命令需先具备固定归档；本轮未找到并验证可复用归档，未执行新扫描，不据此声称通过。

检查 `status.json`、`review.json` 和原始 `semgrep.json`：脚本成功、扫描覆盖完整、无解析/规则跳过错误、`unreviewed_findings=0`、`blocked=false`。逐项读新命中与保护边界后才可更新精确审查记录；不能通配、过滤原告警或批量刷新指纹。

### 9.3 Gitleaks 也是独立必需项

仓库 CI 的 `.github/workflows/quality.yml` 还执行 Gitleaks，并以 `fetch-depth: 0` 检查提交历史。Semgrep 通过不能替代密钥扫描。

本机本轮未找到可直接运行的 Gitleaks，记**未验证**。提供与目标提交绑定的 CI Gitleaks 日志或使用经过确认的本地版本扫描完整历史，报告启用脱敏；只有结果覆盖同一源码目标才可记通过。不要把真实 `.env`、Token、密码或 API Key 写入日志与报告，也不要公开完整 `docker inspect`/`docker compose config` 的环境内容。

## 10. 放行判定

| 门禁 | 通过条件 |
| --- | --- |
| 源码与环境 | 目标及差异可追溯；依赖、生成 Client 和构建环境对应目标 |
| 健康与鉴权 | 长期服务健康；指定公开/受保护接口符合预期；浏览器检查有独立记录 |
| 部署与产物 | app/worker 一致，且另有源码到运行产物对应证据 |
| 迁移 | 全清单、完成/回滚状态和 SQL 校验和核对通过 |
| Linux 后端 | 本次完整运行 exit 0，覆盖完整，失败/未完成/unhandled 为 0，skip 有明确归属 |
| Windows 与前端 | 专用脚本 fixture、完整前端、类型检查与构建通过 |
| 安全 | 当前源码 Semgrep 门禁与 Gitleaks 都有有效结果 |

只汇报上表确实执行的范围。独立集成、真实供应商和运维演练若是目标发布所需门槛，未执行就不能放行；不再以“以上全绿”直接等同于“内网产品可用”。本轮已确认安全证据不足，因此**不能出具整体放行结论**。

## 11. 本轮修订记录与待补项

已核实：源码基线、app/worker 镜像及后端指纹一致；19 条迁移匹配；重新构建后 155 个后端 JS 和 57 个前端目标产物匹配；前端 588/588；Windows 专用脚本 5/5。后端在当前 schema 生成 Client、原生引擎可执行临时层和原测试门槛下完整复跑：1416 passed / 0 failed / 12 skipped / 0 unhandled，exit 0，本项通过。先前一次类型检查超时，以及一次临时层 noexec 导致的 19 个 unhandled 均保留日志，不与最终结果拼接。

明确待补：针对目标源码重新执行安全扫描并审查、Gitleaks、独立集成与真实供应商/运维演练。旧扫描目录、旧 frontend/dist 的时间、历史缓存容量和某次 Worker 启动异常属于带时间的运维记录，不作为永久前置条件或未来验收结论。

验收期间不改变业务库、服务部署、测试门槛、安全 baseline 或系统权限。不执行删除卷/媒体、reset、push、开放公网或跳过钩子；需要修复时转入单独的、已授权的变更流程。新结果包含失败时照实记录，不通过合并零散补跑结果、忽略 unhandled、调整 skip/超时或改计数制造全量通过。
