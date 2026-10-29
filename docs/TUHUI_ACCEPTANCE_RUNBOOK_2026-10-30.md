# 图绘 TUHUI 验收操作手册（面向 Codex 独立验收）

> 日期：2026-10-30｜目标分支提交：`b992b45`
> 适用：对本仓库做**只读验收**，判断当前代码是否满足放行条件
> 原则：命令可复制、结果可判定；发现与基线不符时以实际输出为准，**不得通过放宽门槛、skip 用例、忽略 unhandled 或伪造汇总换取绿灯**

---

## 1. 验收目标与范围

项目：**图绘 TUHUI**（仓库 `ai-drawing-platform`），自部署 AI 电商视觉创作平台。
源码路径本手册记为 `$PROJ`（本机为 `E:\workbuddyai-work\tuhui\ai-drawing-platform`）。

栈：React 18 + Vite 前端；Express + Prisma 5 后端；PostgreSQL 16 + Redis 7 + BullMQ 独立 Worker；Docker Compose 五服务（postgres / redis / migrate 门禁 / app / worker）。

本次验收覆盖：

| 项 | 内容 | 判定来源 |
| --- | --- | --- |
| A | 运行时健康与服务一致性 | 见 §3、§4 |
| B | 源码版本锚点与工作区状态 | 见 §5 |
| C | 数据库迁移是否已应用 | 见 §6 |
| D | 后端完整测试快照（Linux） | 见 §7 |
| E | Windows symlink 平台用例补证（Linux） | 见 §8 |
| F | 前端完整测试快照（宿主本机） | 见 §9 |
| G | 静态安全门禁 | 见 §10 |

不在本次验收范围：真实付费供应商出图/聊天、生产负载与多实例压测、备份恢复与 updater 回退演练、公网 HTTPS 发布。这些未执行，不应被推断为已通过。

---

## 2. 环境与前置

- 宿主：Windows 11 + Docker Desktop（Linux 容器）。命令示例基于 **Git Bash**。
- Linux 测试用例所需的 devDependencies 位于：`$PROJ/.verify-full-20261029/linux-verify/backend/node_modules`（Linux 原生，含 vitest 4.1.11 / vite 8 / sharp-linux-x64，约 457MB）。
- 基础镜像必须用 **`ai-drawing-platform:local`（自带 libssl3）**，不要用 `node:22-bookworm-slim`（见 §7.3 排错）。
- 本机不通外网 npm registry 与 Docker Hub，**不要安装依赖或拉取镜像**，一律复用本地资源。
- 本机 WSL 被安全策略禁用，Linux 环境一律走 Docker 容器。
- Git Bash 调用 docker 时，**容器路径会被 MSYS 转换成 Windows 路径**，所有含 `/app` 的挂载与 `-w` 必须加 `MSYS_NO_PATHCONV=1`。在纯 Linux shell 下不需要。

---

## 3. A. 运行时健康

```bash
cd "$PROJ"
docker compose ps --format 'table {{.Service}}\t{{.Status}}\t{{.Image}}'

# 容器内探针（宿主机匿名访问 /api/* 会返回 401，属正常鉴权行为）
docker compose exec -T app node -e "fetch('http://127.0.0.1:3001/api/health').then(async r => { console.log(r.status); console.log(await r.text()) })"

# worker 健康脚本：无输出且退出码 0 为正常
docker compose exec -T worker node dist/scripts/worker-health.js; echo "exit=$?"
```

**预期**：4 个服务 `healthy`；`/api/health` 返回 200，其中 `database=ok`、`redis=ok`、`worker=ok`、`workers>=1`、`queued=0`、`active=0`、`degraded=false`。

**页面可达性**（宿主机）：`/`、`/workspace`、`/agent`、`/admin/dashboard` 应为 200；`/api/*` 匿名应返回 401。

---

## 4. A. app / worker 镜像一致性核查（关键项）

设计约束是「API 与 Worker 使用同一镜像」，必须核查，否则可能出现两端运行不同版本代码。

```bash
cd "$PROJ"
# 1) 镜像 ID 必须相同
for s in app worker; do
  printf '%-7s %s\n' "$s" "$(docker inspect $(docker compose ps -q $s) --format '{{.Image}}' | cut -c8-19)"
done

# 2) 后端 dist 整体指纹必须一致
for s in app worker; do
  printf '%-7s ' "$s"
  docker compose exec -T $s sh -c 'cd /app/backend/dist && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum'
done
```

**预期**：两个镜像 ID 相同（当前基线 `141b13e73d16`）；两行指纹完全相同（`9b297c5d0987d2f5e489be9ef0e5f92d2848ab99e0f3c60a7d91be86c7dd1706...`）。

不一致时的修复方式（会短暂中断队列消费，确认无活跃任务后执行）：

```bash
docker compose up -d --no-deps --force-recreate worker
```

---

## 5. B. 源码版本锚点

```bash
cd "$PROJ"
git log -1 --format='%h %ad %s' --date=iso
git status --porcelain | wc -l
```

**预期**：`git log -2` 中应包含 `b992b45`（标题 `chore: snapshot full optimization worktree (F01-F17 + UI refinements)`，185 文件，+12240 / −2032）；若本手册已随之提交，HEAD 为该文档提交，二者均属正常。`git status` 必须为 **0 行**——验收开始前工作区不得有未跟踪或已修改文件。

若存在差异，先确认改动是验收产生还是被遗忘的工作——不要直接 reset 或 checkout 丢弃。

---

## 6. C. 数据库迁移状态

```bash
cd "$PROJ"
docker compose exec -T postgres sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select migration_name, left(finished_at::text,19) from _prisma_migrations where finished_at is not null order by finished_at desc limit 10"'
```

**预期**：最新两条为 `20261029120000_agent_chat_branches`（10:23:10）与 `20261029_full_optimization_expand`（07:41:50），即今日两条迁移**已应用到业务库**。

禁止对业务库执行 `migrate reset`、删除卷或破坏性 down migration。

---

## 7. D. 后端完整测试快照（Linux 容器）

### 7.1 为什么必须整仓挂载

测试会读取项目根级文件（`.github/workflows/*`、`.gitleaks.toml`、`security/{semgrep-lock.json,requirements.txt,run_semgrep.py}`、`Dockerfile`、`compose.yaml`、`compose.chatgpt2api.yaml`、`deployment/*`、`scripts/*`、`docs/SECURITY_CHECKS.md` 等）。只挂载 `backend/src` 与 `backend/tests` 会导致批量 ENOENT。同时 `run-safe-tests.cjs` 以 `__dirname/../..` 推导项目根，容器内结构必须是 `/app/backend/tests`。

### 7.2 执行命令

```bash
PROJ="E:/workbuddyai-work/tuhui/ai-drawing-platform"
NM="$PROJ/.verify-full-20261029/linux-verify/backend/node_modules"

MSYS_NO_PATHCONV=1 docker run --rm --entrypoint node \
  -v "$PROJ:/app:ro" \
  -v "$NM:/app/backend/node_modules:ro" \
  -e TMPDIR=/tmp -e LOG_TO_FILES=false \
  -w /app/backend \
  ai-drawing-platform:local tests/run-safe-tests.cjs backend
```

耗时约 **11 分钟**（其中模块 import 约 7 分钟）。runner 会 fork 子进程通过 IPC 回传真实计数，`failed/pending/unhandled/failedModules` 任一非零或非零退出码即为失败。

**预期摘要**：

```json
{"suite":"backend","modules":91,"failedModules":0,"pendingModules":0,
 "total":1428,"passed":1416,"failed":0,"skipped":12,"pending":0,"unhandled":0}
```

即 91 个测试文件（88 通过 / 3 跳过）、1428 条（1416 通过 / 12 跳过），退出码 0。12 条跳过为默认 opt-in 集成（如 `accountDeletionIntegration`、`platformIntegration`、`runtimeScripts`），不计通过。

### 7.3 排错：18 个 unhandled

若出现 `PrismaClientInitializationError: ... libquery_engine-debian-openssl-1.1.x.so.node / libssl.so.1.1: cannot open shared object file`，说明基础镜像缺 openssl，Prisma 回退到了 1.1.x 引擎。这是**环境问题不是断言失败**，修复方式是换用带 libssl3 的 `ai-drawing-platform:local` 作为基础镜像（即上面命令），不要去改测试或放宽 runner。可用下面命令确认：

```bash
docker run --rm --entrypoint sh ai-drawing-platform:local -c 'ldconfig -p | grep libssl; command -v openssl'
```

---

## 8. E. Windows symlink 平台用例补证

以下 3 个文件依赖创建符号链接，**在 Windows 上必然 EPERM**（需管理员或开发者模式），因此必须在 Linux 容器验收：

| 用例 | 主体位置 |
| --- | --- |
| `backendStorageBoundaries.test.ts` | `tests/backendStorageBoundaries.test.ts:75` |
| `videoStorageSecurity.test.ts` | `tests/videoStorageSecurity.test.ts:169` |
| `releaseMetadata.test.ts` | `tests/releaseMetadata.test.ts:76`（`rejects missing migration SQL and symlinked files`） |

```bash
MSYS_NO_PATHCONV=1 docker run --rm --entrypoint node \
  -v "$PROJ:/app:ro" -v "$NM:/app/backend/node_modules:ro" \
  -e TMPDIR=/tmp -e LOG_TO_FILES=false -w /app/backend \
  ai-drawing-platform:local tests/run-safe-tests.cjs backend \
  tests/backendStorageBoundaries.test.ts tests/videoStorageSecurity.test.ts tests/releaseMetadata.test.ts
```

**预期**：3 文件 37 条全部通过，`{"modules":3,"total":37,"passed":37,"failed":0,"skipped":0,"pending":0,"unhandled":0}`，退出码 0。

> 注意：这些是 Windows 平台限制，不是产品缺陷。**不得为了在 Windows 通过而修改这 3 个用例或跳过它们。**

---

## 9. F. 前端完整测试快照（宿主本机）

```bash
cd "$PROJ/frontend"
node tests/run-safe-tests.cjs
```

该 runner 默认即为 frontend，**不要再传 `frontend` 参数**（会被引擎当作 filter 并报 “No test files found”）。耗时约 2.5 分钟。

**预期**：`{"suite":"frontend","modules":61,...,"total":588,"passed":588,"failed":0,"skipped":0,"pending":0,"unhandled":0}`，61 文件 588 条全通过，退出码 0。

---

## 10. G. 静态安全门禁

冻结源码的最终扫描结果保存在：

```
$PROJ/.verify-full-20261029/security-locked-j4medv5u/reports/scan/{status.json,review.json,semgrep.json,semgrep.sarif,scan.log}
```

基线：`scanned_files=638`、`findings=97`、`reviewed_findings=97`、`unreviewed_findings=0`、`blocked=false`、`success=true`。**97 是审计命中而非零告警**，91 条精确条目逐项绑定全文件与 supporting guards 的 SHA。

复扫方式依据 `docs/SECURITY_CHECKS.md`：用本地 `semgrep/semgrep:1.182.1` 镜像只读挂载源码，运行 `python security/run_semgrep.py`，保持固定规则 commit/归档 SHA。**本次验收未重跑该命令**，上述基线来自冻结报告；如需复现请自行执行并与该 JSON 比对，不要直接引用本文件当作新的通过证据。

---

## 11. 验收结论判定门槛

| 检查 | 必须通过的条件 | 未达标处理 |
| --- | --- | --- |
| A 运行时 | 4 服务 healthy，health 接口各项 ok，页面 200 / API 匿名 401 | 查 `docker compose logs`，先恢复再验收 |
| A 镜像一致 | app 与 worker 镜像 ID 相同且 dist 指纹相同 | 按 §4 重建 worker |
| B 版本锚点 | HEAD 明确、`git status` 干净 | 记录差异，勿粗暴回滚 |
| C 迁移 | 今日两条迁移已落库 | 由运维处理，勿自行 reset |
| D 后端快照 | 1416 通过 / 0 失败 / 0 unhandled，exit 0 | 先按 §7.3 排除环境，再定位产品缺陷 |
| E symlink 补证 | Linux 下 37/37 | 不得在 Windows 改用例绕过 |
| F 前端快照 | 588/588，exit 0 | 按失败文件定位 |
| G 安全门禁 | `unreviewed_findings=0`、`blocked=false` | 新增发现须逐项复核，不得加通配规则或批量刷指纹 |

**放行结论口径**：以上全绿 → **本地 / 内网自部署可放行**；**公网生产发布仍需补齐**真实付费供应商链路、生产负载与多实例、备份恢复与 updater 回退演练，且需配置 HTTPS 反向代理。这两者不等价，不能混称。

---

## 12. 红线（违反即验收无效）

1. 不得用 skip、忽略 unhandled、伪造 IPC summary、降低安全 baseline、放宽 runner 门槛换取绿灯。
2. 不得修改上述任何测试来掩盖失败；可以让位给环境的，先修环境。
3. 不得执行 `migrate reset`、删卷、破坏性 down migration、`rm -rf` 媒体或 `/data`。
4. 不得把 `.env`、JWT/加密密钥、真实 API Key 写进提交、报告或会话产物；需要时用占位符。
5. 不得 `git push`、不得对外发布或改动 CORS / 绑定地址到 `0.0.0.0`（除非另有明确授权）。
6. 不得使用 `--no-verify` 跳过钩子。

---

## 13. 本机当前留存项（非本次验收范围，供参考）

- 本地 `frontend/dist` 仍是 10:13 的旧产物；容器内的 22:47 产物才是部署来源（`.verify-full-20261029/frontend-dist-xgYIU1` 为非清理验证构建产物）。部署以镜像为准，不影响验收结论。
- Docker build cache 约 21.36GB 可回收；清理属破坏性操作，需另行授权。
- worker 曾在 19:04 连续 3 次启动失败后自愈（`bootstrap failure received`），本次重建后 healthy 且无错误日志。
