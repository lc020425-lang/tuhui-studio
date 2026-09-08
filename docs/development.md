# Windows 本地开发

本指南面向当前 main 及从其创建的开发分支，不把某台机器上的数据库路径、账号或测试数量当作通用默认值。已发布 `v1.0.0` 的后端依赖基线为 Prisma 5；Windows 已验证 Node 24.18.0/npm 11.16.0，Linux 发布使用 Node 22。不会要求卸载或替换现有 Node。

## 1. 选择已有工作区还是新 clone

**已有 `.env`、`.local` 或数据库的工作区：不要运行初始化器，也不要复制下面的首次迁移段。** 先运行：

```powershell
npm.cmd run dev:status
```

确认配置用途、服务状态和当前数据库后再继续日常开发。不要删除旧文件来绕过初始化拒绝。

新 clone 在新的个人工作目录中取得当前主分支，再为自己的修改创建工作分支：

```powershell
git clone --branch main --single-branch https://github.com/lc020425-lang/ai-drawing-platform.git
cd ai-drawing-platform
node --version
npm.cmd --version
git status --short
```

当前 main 与后续开发分支包含文档检查命令。若检出 `v1.0.0` 标签，应使用该标签已有的命令，不假设后加的 `docs:check` 也在旧标签中。

## 2. 全新环境初始化：必须先于创建 .local

```powershell
node scripts/init-local.cjs
if ($LASTEXITCODE -ne 0) { throw '初始化被拒绝或未完成，保留现场并停止' }
```

初始化器独立生成管理员密码、JWT 和配置加密密钥，建立 `backend/.env`、`frontend/.env.local`、`.local/` 和用途标记；不打印秘密，不创建数据库，不执行迁移。

- 新初始化器的管理员用户名是 `local-admin`；Docker 新安装默认 `admin`，旧机器账号可能不同，以对应配置/初始化输出为准。
- 新库的预定路径为 `.local/data/local-dev.db`，不是历史记录中的 samples/refactor/windows-dev 数据库。
- 初始化器会新建逐项目 `ignore-scripts=true` 配置，保留已有 `.npmrc`。保留文件应私下审查，不能假设其配置安全。
- Windows 下文件 mode 不等于 NTFS ACL 已核验；应在本机私下检查目录继承权限。不要截图/打印真实 `.env`。

## 3. 安装锁定依赖，并逐包审查脚本

根 package.json 只是命令入口，没有根锁文件，不在根目录运行 `npm ci`。

以下命令适用于已审查的 v1.0.0 依赖基线。先核对 package.json、锁文件及安装包的生命周期脚本：后端 `prisma`、`@prisma/engines`、`@prisma/client` 均为 **5.22.0**，前端 `esbuild` 为 **0.25.12**。版本或脚本改变时必须重新审查，不能机械执行。

```powershell
Push-Location .\backend
try {
  npm.cmd ci --ignore-scripts --include=dev --include=optional
  if ($LASTEXITCODE -ne 0) { throw '后端依赖安装失败' }
} finally { Pop-Location }

Push-Location .\frontend
try {
  npm.cmd ci --ignore-scripts --include=dev --include=optional
  if ($LASTEXITCODE -ne 0) { throw '前端依赖安装失败' }
} finally { Pop-Location }
```

完成逐包审查后，只对必要包执行命令级授权，不改全局审批设置：

```powershell
$names = @('CHECKPOINT_DISABLE', 'PRISMA_GENERATE_SKIP_AUTOINSTALL', 'PRISMA_SKIP_POSTINSTALL_GENERATE')
$previous = @{}
foreach ($name in $names) { $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
try {
  $env:CHECKPOINT_DISABLE = '1'
  $env:PRISMA_GENERATE_SKIP_AUTOINSTALL = 'true'
  $env:PRISMA_SKIP_POSTINSTALL_GENERATE = 'true'
  Push-Location .\backend
  try {
    npm.cmd rebuild prisma --ignore-scripts=false --foreground-scripts
    if ($LASTEXITCODE -ne 0) { throw 'Prisma 预检查失败' }
    npm.cmd rebuild @prisma/engines --ignore-scripts=false --foreground-scripts
    if ($LASTEXITCODE -ne 0) { throw 'Prisma 引擎准备失败' }
    npm.cmd rebuild @prisma/client --ignore-scripts=false --foreground-scripts
    if ($LASTEXITCODE -ne 0) { throw 'Prisma 客户端包准备失败' }
    node node_modules/prisma/build/index.js generate --schema prisma/schema.prisma
    if ($LASTEXITCODE -ne 0) { throw 'Prisma 客户端生成失败' }
  } finally { Pop-Location }
} finally {
  foreach ($name in $names) { [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process') }
}

Push-Location .\frontend
try {
  npm.cmd rebuild esbuild --ignore-scripts=false --foreground-scripts
  if ($LASTEXITCODE -ne 0) { throw 'esbuild 准备失败，先检查平台可选包，不全局放开脚本' }
} finally { Pop-Location }
```

安装审查还要核对平台可选二进制与完整性，不授权意外新增的包。`allowScripts` 中的记录不代替显式 `--ignore-scripts` 和逐包审查；不运行 `npm audit fix --force`。Linux 镜像中的依赖策略有自己的平台约束，不在 Windows 上执行该 Linux helper。

## 4. 只迁移刚创建的新 SQLite 开发库

先阅读 `backend/prisma/schema.prisma` 和迁移 SQL，确认 SQLite 数据源、用途和所有表变更。已有库需要单独的迁移/备份决定，不能套用这一段。这里不是迁移生产或接管历史数据库的工具。

下面只适用于刚由初始化器生成、没有其他写进程的可信个人工作区：固定目标路径，核对非秘密用途标记、拒绝已有数据库/旁文件，再以 `CreateNew` 排他创建本次拥有的空文件。失败后保留现场，不自动删除或重跑。

```powershell
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath '.').ProviderPath
$db = Join-Path $root '.local\data\local-dev.db'
$marker = Get-Content -Raw -LiteralPath (Join-Path $root '.local\environment-created.json') | ConvertFrom-Json
if ($marker.schemaVersion -ne 1 -or $marker.databaseInitialized -ne $false -or
    [IO.Path]::GetFullPath($marker.root) -ne $root -or
    [IO.Path]::GetFullPath($marker.database) -ne $db) {
  throw '用途标记不匹配；不能对当前环境猜测迁移目标'
}
foreach ($directory in @($root, (Join-Path $root '.local'), (Split-Path -Parent $db))) {
  if ((Get-Item -LiteralPath $directory).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw '首次迁移不接受链接目录'
  }
}
if (@(Get-ChildItem -LiteralPath (Split-Path -Parent $db) -Filter 'local-dev.db*' -Force).Count -ne 0) {
  throw '数据库或旁文件已存在；先确认用途，禁止 reset 或覆盖'
}
$handle = [IO.File]::Open($db, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
$handle.Dispose()
$previousDatabaseUrl = $env:DATABASE_URL
$previousCheckpoint = $env:CHECKPOINT_DISABLE
try {
  $env:DATABASE_URL = 'file:' + ($db -replace '\\', '/')
  $env:CHECKPOINT_DISABLE = '1'
  node .\backend\node_modules\prisma\build\index.js migrate deploy --schema .\backend\prisma\schema.prisma
  if ($LASTEXITCODE -ne 0) { throw '新库迁移失败：保留数据库与日志，停止，不自动重跑' }
} finally {
  $env:DATABASE_URL = $previousDatabaseUrl
  $env:CHECKPOINT_DISABLE = $previousCheckpoint
}
```

这段不会把用途标记的 `databaseInitialized` 自动改为 true；该字段只表示初始化器本身没有迁移，不能作为以后重跑迁移的依据。数据库一旦存在，就不再走“全新库”路径。

## 5. 启动、验证、停止

```powershell
npm.cmd run dev
npm.cmd run dev:status
Invoke-WebRequest -Uri http://127.0.0.1:3001/api/health -UseBasicParsing
npm.cmd run docs:check
npm.cmd test
npm.cmd run build
# 按需停止；不删除数据或日志
npm.cmd run dev:stop
```

前端 `http://127.0.0.1:5173`；后端 `http://127.0.0.1:3001`。根启动器固定回环并检查端口/PID/启动时间，不会为释放端口停止其他程序。不要绕开它裸启动 Vite 来解决端口问题。

管理员初始密码仅在本机私有 `backend/.env` 中查看。已有账号不会因为重启重新同步密码，不要改环境文件来猜测重置既有账号。

## 数据与日志

- `.local/environment-created.json`：新初始化器的非秘密用途信息。
- `.local/dev-processes.json`：进程记录；`.local/logs/`：脱敏终端日志。
- 活跃数据库/素材目录以当前配置为准，不能根据历史文档猜测。
- 测试使用独立临时 fixture，不复用上述活跃数据；详见[测试说明](testing.md)。

本指南命令按源码核对；编写文档不会在你的已有环境重新执行初始化、迁移或付费模型调用。出现不匹配、已有目标或失败时先保留现场，按[排障指南](troubleshooting.md)处理。
