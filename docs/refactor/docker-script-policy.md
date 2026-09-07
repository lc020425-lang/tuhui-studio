# Docker 构建依赖脚本策略（独立源码修复）

## 范围与结论

此交付只落实已批准交接方案中“按包审查必要安装脚本、不全局放开任意安装脚本”的 Docker 子项。它不是 Docker 构建、部署或生产验收结果。

- 保留 `ARG NODE_IMAGE=node:22-bookworm-slim`，不升级 Node、npm 或任何依赖；不修改三个 `package.json` 和两个锁文件。
- 只修改 `Dockerfile`，新增 `docker/build-dependency-policy.cjs`、`scripts/testing/docker-script-policy.test.cjs` 和本文。
- 不修改 `compose.yaml`、数据库 schema、迁移、应用逻辑、现有 entrypoint 或其他测试/开发脚本。主线程的图片任务变更不属于此交付。
- 不安装依赖或系统软件，不执行 Docker/容器/卷/WSL/防火墙操作，不读取真实 `.env`、数据库、凭据或 SSH 私钥，不启动或停止服务，不提交、不推送。
- 原有 `backend-base` 与 `runtime` 段落逐字保留（测试按统一换行后计算摘要）；已有系统软件安装声明没有增加或执行。

## 实施策略

### 1. 默认拒绝自动安装钩子

两个构建阶段都设置 `ENV npm_config_ignore_scripts=true`；两处依赖安装明确使用：

```text
npm ci --ignore-scripts --include=dev --include=optional
```

后端裁剪保留 `npm prune --omit=dev` 的用途并加上 `--ignore-scripts`。构建所需 devDependencies 和平台二进制 optionalDependencies 仍然安装；不采用删除 optional 依赖来规避脚本的做法。

现有 `npm run build` 保留为显式执行的项目构建命令，默认脚本策略继续由构建阶段环境传递。三个项目 manifest 当前没有安装生命周期钩子。策略不依赖 manifest 的 `allowScripts` 属性或升级 npm 来工作；目标镜像实际附带的 npm 补丁版本仍需未来获准构建时核对。

### 2. 独立、带版本断言的构建步骤

构建助手只在两个 build 阶段复制到 `/usr/local/lib/docker-build-dependency-policy.cjs`，不复制到 runtime。

助手先检查 Linux、Node 主版本 22、明确的 `frontend` / `backend` 模式和锁文件格式 v3，再检查所有待审包的锁定版本、已安装 manifest 的包名/版本与生命周期声明。全部检查完成前不执行任何包代码。锁文件中 `hasInstallScript` 的完整路径/版本集合必须与审查快照一致，新增或嵌套安装钩子不能自动获得许可。

实际命令使用固定路径及参数数组，不经过 shell、不调用 `npm rebuild`、`npm exec`、`npx` 或全局 Prisma CLI。子步骤继承 `npm_config_ignore_scripts=true`；Prisma 还设置 `PRISMA_GENERATE_SKIP_AUTOINSTALL=true` 和 `PRISMA_SKIP_POSTINSTALL_GENERATE=true`。

- **frontend**：要求匹配架构的已安装 `@esbuild/linux-${process.arch}@0.25.12`，直接执行其本地二进制的 `--version`，并断言输出为 `0.25.12`。不运行 `esbuild/install.js`。平台包/文件缺失、版本不符或存在 `ESBUILD_BINARY_PATH` 外部覆盖时立即失败，不自行下载或安装替代文件。测试使用 x64 / arm64 内存夹具；这不是这两种 Linux 架构的运行验收。
- **backend**：检查 Prisma 三个包均为 `5.22.0`、sharp 为 `0.35.3`，并预先确认两个固定入口文件存在。仅直接执行 `@prisma/engines/scripts/postinstall.js`，随后执行本地 `prisma/build/index.js generate --schema prisma/schema.prisma`。保留原生成路径，不运行 migrate、db push、seed 或任何数据库初始化命令。子进程报错向上传播，阻止后续步骤。

## 安装脚本审查依据

依据是仓库两个 v3 锁文件、三个项目 manifest，以及本机已安装的对应版本包源码。以下仅是安装钩子/构建入口审查，不是对所有依赖代码的安全审计。未将没有有效返回的外部文档检索作为证据。

| 包与锁定版本 | 已读取的主要依据 | 决策与理由 |
| --- | --- | --- |
| frontend `esbuild@0.25.12` | `frontend/package-lock.json`；`frontend/node_modules/esbuild/package.json`、`install.js`、`bin/esbuild`、`lib/main.js` 的二进制解析分支 | manifest 的 postinstall 为 `node install.js`。安装入口包含版本检查、二进制链接优化，以及缺包时二次 npm 安装/直接下载回退；CLI 可直接解析 optional 平台包。因此不执行安装入口，只检查已锁定平台二进制版本。 |
| backend `@prisma/engines@5.22.0` | `backend/package-lock.json`；`backend/node_modules/@prisma/engines/package.json`、`scripts/postinstall.js`、`dist/scripts/postinstall.js` | 保留唯一需要单独放行的安装钩子，用于构建内引擎准备。发布版本走固定 dist 入口；开发用 `version === 0.0.0` 分支不会通过版本断言。dist 入口按 `@prisma/engines-version` 请求 query/schema 引擎、维护下载锁，可能访问网络并写构建层/缓存。 |
| backend `prisma@5.22.0` | `backend/node_modules/prisma/package.json`、`scripts/preinstall-entry.js`、`preinstall/index.js`，以及 `build/index.js` 中生成/自动安装控制分支 | preinstall 只做最低 Node 16.13 检查；助手已要求 Node 22，因此不执行该钩子。直接使用已安装的本地 CLI 生成客户端；禁止缺包时自动安装。CLI 仍是生产依赖，原有运行阶段迁移能力不作调整。 |
| backend `@prisma/client@5.22.0` | `backend/node_modules/@prisma/client/package.json`、`scripts/postinstall.js` | 钩子创建默认客户端占位文件、间接寻找本地/全局 CLI 并生成客户端，部分错误会被转成警告或成功退出。跳过该包装入口，由显式本地 `generate` 代替，不放开整包生命周期。 |
| backend `sharp@0.35.3` | 锁文件；`backend/node_modules/sharp/package.json` | 当前 manifest 没有安装生命周期钩子。`build: node install/build.js` 是显式维护命令，不是 install/postinstall；不运行、不 rebuild。保留锁中的 `@img/sharp-linux-* @0.35.3` 和对应 libvips `1.3.2` optional 包，原生加载尚未在容器验证。 |
| 两侧 `fsevents@2.3.3` | 锁文件的 `hasInstallScript`、`optional: true`、`os: ["darwin"]` | 属于 Darwin-only 可选依赖，不在 Linux 放行任何钩子。助手明确检查这些约束；此包脚本未执行，也不声称已完成其源码审计。 |

引擎准备依赖锁中已有的 `@prisma/debug`、`@prisma/fetch-engine`、`@prisma/get-platform`（均为 `5.22.0`），以及 `@prisma/engines-version@5.22.0-44.605197351a3c8bdd595af2d2a9bc3025bca48ea2`。这些传递包由原锁文件约束，不新增安装许可。

### 可复核的本地审查指纹

下面是本次实际读取文件的 SHA-256，不是助手中的额外脚本内容白名单，也不等同于 npm 包归档的 SRI。助手执行版本/入口声明断言，包分发内容仍依赖经审查的锁文件及 npm 安装完整性机制；未重新下载归档比对本地安装目录。

```text
frontend/node_modules/esbuild/install.js
10f6fa3644d8d23d066ff67b0ae449074e75884503546a9fedb667f1dcb9ade2
frontend/node_modules/esbuild/bin/esbuild
3d1037d9a128440856daec17f4358ebb465b73823858a88a5fe1ce702cc17944
backend/node_modules/@prisma/engines/scripts/postinstall.js
c4219fdab06232498675a5372968a9eed209696a1a825c88ccc4f247a922f1b0
backend/node_modules/@prisma/engines/dist/scripts/postinstall.js
81fbf4bc8b69cbdf023f6ba0ef168e4eeb1cfff7bd070793ae7c63fd015bd1c8
backend/node_modules/prisma/preinstall/index.js
704adae17c3f283855154062ee056792d2212cd0f15460979be891f7e33b2562
backend/node_modules/prisma/build/index.js
ff0102cdfadfecb884c5f0b6e43661f4ef2a31917dbfad3157236ba8e8532388
backend/node_modules/@prisma/client/scripts/postinstall.js
d74f4d6b63eb274012518b87504b47e0be2e13d946527723770009ccb29dd804
backend/node_modules/sharp/package.json
0f3a7e7eb4f22978dfde46e6c7c6ecf3b86b43e33c3d366de88b334b4610c3ff
```

## 隔离验证与实际输出

使用现有 Windows Node `v24.18.0`；只读核对的本机 npm 为 `11.16.0`。不把宿主 Node 测试结果描述成镜像 Node 22 兼容性已通过。

测试直接读取 Dockerfile 和锁文件，其他输入在内存中合成；通过 `node:vm` 执行自己的助手代码，文件系统和子进程接口均由内存替身提供。不加载第三方包、不执行 esbuild/Prisma、不访问网络、不落盘夹具、不导入现有开发/数据库测试入口，也不借用真实环境变量。此替身仅用于测试可信的项目代码，不是执行任意不可信代码的安全沙箱。

独立运行方式（不会调用根项目测试脚本）：

```powershell
node --test D:\Projects\ai-drawing-platform\scripts\testing\docker-script-policy.test.cjs
node --check D:\Projects\ai-drawing-platform\docker\build-dependency-policy.cjs
node --check D:\Projects\ai-drawing-platform\scripts\testing\docker-script-policy.test.cjs
git -C D:\Projects\ai-drawing-platform diff --check -- Dockerfile docker/build-dependency-policy.cjs scripts/testing/docker-script-policy.test.cjs docs/refactor/docker-script-policy.md
```

测试按“先失败、再修复”执行：

```text
修复前：tests 42 | pass 3  | fail 39 | exit 1
修复后：tests 42 | pass 42 | fail 0  | exit 0
```

两个 `node --check` 均退出 0，限定路径的 `git diff --check` 退出 0；另外直接检查了四个交付文件（包括未跟踪新文件），未发现尾随空白或合并冲突标记。三个 manifest、两个锁文件、现有 entrypoint 与 `.dockerignore` 的 SHA-256 与任务开始时一致。

修复前的失败包含两处未禁用脚本的安装命令、构建阶段缺少默认禁用策略、prune 未禁用脚本，以及尚未实现的助手。覆盖版本漂移、生命周期声明变动、新增/嵌套安装钩子、Darwin-only 约束变化、错误参数/系统/Node 主版本、缺失平台二进制、外部路径覆盖、缺失本地 CLI 和子步骤失败传播。

## 未证明的事项与后续边界

1. **没有执行 `docker build` / `docker run`、依赖安装、真实生成、TypeScript/Vite 构建或应用测试。** 只证明此次命令策略、版本防护和模拟控制流，不能宣称镜像可构建或业务已可运行。
2. Node 22 镜像及其实际 npm 版本、Linux x64/arm64 下 esbuild、Prisma OpenSSL 引擎和 sharp/libvips 的实际可用性，需要以后单独获准的隔离构建/运行验收。现有浮动镜像标签未改成摘要，不承诺位级可重复性。
3. 引擎准备和显式 Prisma 生成仍可能联网下载平台引擎；不是离线 Docker 构建。上游引擎 postinstall 会吞掉部分下载错误，不能以其退出 0 作为引擎就绪证据；显式生成失败必须阻断构建，但本次没有实际验证下载/生成。
4. 默认禁用 npm 安装钩子不等于所有依赖代码都被沙箱化。显式构建命令、Prisma CLI/引擎及 schema 中的生成器仍属于受信构建输入；未读取或修改 schema，也没有扩展生成器许可。新增自定义生成器须另行审查。
5. 未验证运行阶段的健康检查、非 root 权限、信号退出、迁移、卷/数据持久化或升级兼容性；既有 entrypoint 的数据库行为完全不变。未读取真实 `.env` 或数据库来辅助验证。
6. 后续依赖升级若改变被断言版本、安装钩子集合或入口声明，应重新审查并更新此策略与独立测试；不能删除断言或恢复 unrestricted `npm ci` 来绕过失败。
