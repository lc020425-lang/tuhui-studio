> 2026-10-25 框架更新：本文件为旧 AgentRun / AgentShot 电商 Agent 的历史上线手册。当前 /agent 对话框架按 AGENT_RUNTIME.md 与 DOCKER_DEPLOY.md 部署，不执行下文旧业务接入步骤。

# 作图 Agent 上线执行手册（服务器 Codex 专用）

> 交付对象：服务器上的 Codex。
> 执行方式：从第 1 步按顺序做到第 12 步；每一步末尾的「完成判据」全部满足后再进入下一步。
> 目标环境：Ubuntu 24.04 + Docker Engine + Docker Compose plugin。
> 代码基线：包含 `backend/prisma/migrations/20260921170000_add_agent_runs/` 的 `draw-v0.2.1`。
> 执行边界：只做部署、配置与验收。发现代码缺陷先报告，不要在生产容器里手改源码，也不要手工改表结构。

## 给服务器 Codex 的执行指令（用户可直接粘贴）

> 读取本仓库的 `docs/AGENT_GO_LIVE.md`，从第 1 步做到第 12 步，完成每一步的「完成判据」后再继续。第 5 步构建失败、或遇到附录 C 的故障时，停止操作并汇报现场证据（`docker compose ps`、相关服务最近 200 行日志、已脱敏的 `.env` 键名），不要删除数据卷，不要执行 `prisma migrate dev`。

## 0. 这次上线交付什么

本次把 `/create` 页面接到了服务端 Agent 编排，并新增了持久化与质检：

- `/create` 的「Agent 生成整套」调用 `POST /api/agent/ecommerce`，由服务端拆分并执行整套任务。
- 新增 `AgentRun` / `AgentShot` 两张表，任务与每张图的状态、`generationId`、attempt、质检分数落库。
- Agent 输入图存放在上传卷的 `agent-inputs/<runId>/`，任务终态后自动删除。
- 生成图默认私有，用户点「加入资产」后才进入资产流。
- 低于 60 分的图自动重绘一次，之后仍不达标则该张标记失败。
- 任务轮询 `GET /api/agent/ecommerce/:id` 不消耗生图限流；创建任务的 POST 才消耗。

本次新增的迁移是 `20260921170000_add_agent_runs`，由 Compose 的 `migrate` 一次性服务自动执行，不需要人工跑 SQL。

## 1. 确认代码与目录

```bash
cd /opt/draw-v0.2.1        # 换成实际部署目录；代码还没上传就先解压/拉取到这个目录
pwd
test -f compose.yaml && test -f Dockerfile && test -f deploy-ubuntu.sh \
  && test -f backend/prisma/migrations/20260921170000_add_agent_runs/migration.sql \
  && echo "BASELINE OK"
grep -c "本轮落地结果" docs/AGENT_ARCHITECTURE.md    # 期望输出 >= 1
grep -c "20260921170000_add_agent_runs" docs/AGENT_GO_LIVE.md
```

完成判据：输出 `BASELINE OK`，两个 `grep -c` 都返回大于等于 1。若 `BASELINE OK` 没出现，说明代码不是本次基线，停止部署并报告缺了哪个文件。

## 2. 判断首次部署还是升级

```bash
test -f .env && echo "EXISTING INSTALL" || echo "FRESH INSTALL"
docker compose ps 2>/dev/null || true
```

| 场景 | 走法 |
| --- | --- |
| 服务器从未部署过（没有 `.env`，`docker compose ps` 为空） | 跳到第 4 步，用 `./deploy-ubuntu.sh` 生成密钥并启动，然后从第 6 步继续 |
| 已有实例在运行（有 `.env` 和容器） | 继续第 3 步备份，再走第 4～9 步 |

完成判据：明确写下本机属于哪种场景，并记录当前容器状态。

## 3. 升级前备份（已有实例必做）

先解析真实卷名与镜像 ID，给旧镜像打回滚标签，再停写入方并备份数据库、媒体卷和密钥文件。PostgreSQL 与 Redis 保持运行。

```bash
mkdir -p backups

# 0) 先解析真实值：.env 里的变量不会自动进入当前 shell
PREV_IMAGE_ID="$(docker compose images -q app | head -n1)"
APP_DATA_VOLUME="$(docker inspect "$(docker compose ps -q app)" \
  --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}')"
test -n "$PREV_IMAGE_ID" && test -n "$APP_DATA_VOLUME"

# 1) 给旧镜像打回滚标签
docker image tag "$PREV_IMAGE_ID" "ai-drawing-platform:pre-agent-$(date +%Y%m%d-%H%M%S)"

# 2) 停掉写入方（postgres / redis 保持运行）
docker compose stop app worker

# 3) 数据库逻辑备份
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  | gzip > "backups/postgres-$(date +%Y%m%d-%H%M%S).sql.gz"

# 4) 媒体与日志卷备份
docker run --rm --user 0:0 --entrypoint tar \
  --mount type=volume,source="$APP_DATA_VOLUME",target=/data,readonly \
  --mount type=bind,source="$(pwd)/backups",target=/backup \
  "$PREV_IMAGE_ID" \
  -czf "/backup/data-$(date +%Y%m%d-%H%M%S).tar.gz" -C /data .

# 5) 密钥备份
cp .env "backups/env-$(date +%Y%m%d-%H%M%S).bak"

ls -lh backups
```

若 `test -n` 失败，说明当前没有可回滚的 app 容器或 `/data` 挂载，先停止部署并报告，不要带着不完整的备份继续。

完成判据：`backups/` 下同时存在非空的 `postgres-*.sql.gz`、`data-*.tar.gz`、`env-*.bak`，且 `docker images | grep pre-agent` 能看到回滚标签。备份文件包含私密媒体与密钥，权限收紧，不要外传。

## 4. 核对 `.env`

```bash
grep -E '^(JWT_SECRET|API_CONFIG_ENCRYPTION_KEY|ADMIN_PASSWORD|POSTGRES_PASSWORD)=' .env \
  | sed 's/=.*/=<set>/'
```

规则：

- `JWT_SECRET`、`API_CONFIG_ENCRYPTION_KEY` 各至少 32 字符；`ADMIN_PASSWORD` 12～72 字节；`POSTGRES_PASSWORD` 至少 16 字符。
- 首次部署：直接运行 `./deploy-ubuntu.sh`，它会生成以上密钥并**只打印一次**初始管理员密码，立刻记录到密码管理器。
- 已有实例：只补空值，绝不改已有的 `JWT_SECRET`（改了所有人掉线）和 `API_CONFIG_ENCRYPTION_KEY`（改了数据库里已加密的供应商密钥无法解密）。
- 保持 `APP_BIND_HOST=127.0.0.1`，由宿主机反代对外；`GENERATE_RATE_LIMIT=20` 表示每用户每小时 20 次生图准入，一次 Agent 整套任务算 1 次。

完成判据：四个密钥都非空，且已有实例上这两个关键密钥的值与备份一致。

## 5. 构建与启动

```bash
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 180
```

说明：`migrate` 服务会先执行 `prisma migrate deploy`，`app` 和 `worker` 通过 `service_completed_successfully` 等它成功后才启动。首次部署用 `./deploy-ubuntu.sh` 等价于上面的构建启动，并额外做健康等待。

硬性禁止：

- 不要在服务器执行 `prisma migrate dev`（那是本地开发命令，可能重置数据）。
- 不要执行 `docker compose down -v`，也不要删除 `app-data` / `postgres-data` / `redis-data` 三个卷。
- 不要在运行中的容器里改源码或手工 `ALTER TABLE`。

完成判据：命令退出码为 0；若超时，先看附录 C，不要盲目重跑。

## 6. 健康检查与迁移核验

```bash
docker compose ps

curl -fsS "http://127.0.0.1:${APP_PORT:-3001}/api/health"

docker compose exec -T app ./node_modules/.bin/prisma migrate status

# 从容器读取真实数据库用户名与库名（.env 变量不在当前 shell 里）
POSTGRES_USER="$(docker compose exec -T postgres sh -c 'printf %s "$POSTGRES_USER"')"
POSTGRES_DB="$(docker compose exec -T postgres sh -c 'printf %s "$POSTGRES_DB"')"

docker compose exec -T postgres psql \
  -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -c "SELECT to_regclass('public.\"AgentRun\"') AS agent_run, to_regclass('public.\"AgentShot\"') AS agent_shot;"

docker compose exec -T worker node dist/scripts/worker-health.js && echo "WORKER OK"
```

期望结果：

- `docker compose ps`：`migrate` 为 `Exited (0)`，`postgres` / `redis` / `app` / `worker` 均为 `healthy`。
- `/api/health` 返回 `"status":"ok"`、`"database":"ok"`、`"redis":"ok"`、`"worker":"ok"`，且 `workers` 大于等于 1。
- `prisma migrate status` 输出 `Database schema is up to date!`，并列出 4 个迁移，包含 `20260921170000_add_agent_runs`。
- SQL 查询的 `agent_run` 与 `agent_shot` 两列都不为 null。
- 最后输出 `WORKER OK`。

注意：`worker` 有 30 秒启动宽限期。刚启动时 health 返回 503 属正常，等 30～60 秒重试；持续 503 再进附录 C。

## 7. 管理后台配置

用浏览器打开 `https://<你的域名>/login`，用管理员账号登录后进入 `/admin/dashboard`：

1. **API 配置**：配置语言模型供应商与站点默认语言模型（Agent 规划、看图用），再配置绘图模型（gpt-image-2 或兼容模型）。
2. 绘图模型必须支持图生图：Agent 会把产品图作为 `sourceImage` 传入，不支持图生图的模型会被前端过滤掉。
3. **Agent 与 Skill**：确认至少保留 1 个 Skill；需要自定义效果策略时在这里导入或编辑。
4. **站点设置 → 联网搜索（风格调研）**：只有需要「联网搜索热门风格」时才配置 Tavily 或 Brave 的 API Key。
5. 按需调整生图限流与 AI 并发上限。

无界面核对绘图模型是否已就绪：

```bash
curl -fsS "http://127.0.0.1:${APP_PORT:-3001}/api/config/providers/image" \
  | python3 -c 'import json,sys; d=json.load(sys.stdin); print([(p["provider"], m) for p in d for m in p.get("models", []) if (p.get("capabilities") or {}).get(m, {}).get("imageToImage")])'
```

完成判据：上面的命令输出非空列表，且列表中包含你打算用于 Agent 的「供应商 + 模型」。

## 8. 端到端冒烟验收

### 8.1 轮询限流回归（不消耗生图额度）

```bash
BASE="http://127.0.0.1:${APP_PORT:-3001}"
TOKEN=$(curl -fsS -X POST "$BASE/api/user-auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"username\":\"${ADMIN_USERNAME:-admin}\",\"password\":\"$(grep -m1 '^ADMIN_PASSWORD=' .env | cut -d= -f2-)\"}" \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])')

for i in $(seq 1 25); do
  curl -s -o /dev/null -w '%{http_code}\n' \
    -H "Authorization: Bearer $TOKEN" \
    "$BASE/api/agent/ecommerce/00000000-0000-4000-8000-000000000000"
done | sort | uniq -c
```

期望输出只有一行 `25 404`。若出现 `429`，说明轮询限流修复没有生效，停止验收并报告。

说明：上面的登录命令直接读取 `.env` 里的密码。若密码包含双引号或反斜杠导致 JSON 报错，请改用 Python 的 `json.dumps` 组装登录请求，不要直接拼 shell JSON。

### 8.2 完整生成（消耗真实模型额度）

把附录 B 的内容保存为 `/tmp/agent-smoke.py`，然后：

```bash
python3 /tmp/agent-smoke.py \
  --base-url "http://127.0.0.1:${APP_PORT:-3001}" \
  --username "${ADMIN_USERNAME:-admin}" \
  --password "$(grep -m1 '^ADMIN_PASSWORD=' .env | cut -d= -f2-)" \
  --image /path/to/real-product.png \
  --platform taobao
```

脚本会自己挑选已配置的图生图模型，提交 `1 张主图 + 1 张详情图`，轮询到终态并打印每张状态。期望以 `OK` 结束。

随后核对落库与输入目录清理：

```bash
POSTGRES_USER="$(docker compose exec -T postgres sh -c 'printf %s "$POSTGRES_USER"')"
POSTGRES_DB="$(docker compose exec -T postgres sh -c 'printf %s "$POSTGRES_DB"')"

docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -c "SELECT id, status, \"mainCount\", \"detailCount\", \"updatedAt\" FROM \"AgentRun\" ORDER BY \"createdAt\" DESC LIMIT 3;"

docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -c "SELECT position, \"imageType\", status, attempts, (\"generationId\" <> '') AS has_generation FROM \"AgentShot\" ORDER BY \"createdAt\" DESC LIMIT 6;"

docker compose exec -T app sh -c 'ls /data/uploads/agent-inputs 2>/dev/null || echo EMPTY'
```

完成判据（全部满足）：

- 脚本以 `OK` 结束，最近一条 `AgentRun.status` 为 `completed`（允许 `partial`，但必须能看到明确的失败原因）。
- 至少一张 `AgentShot` 为 `completed` 且 `has_generation = t`。
- 刚完成任务的 `agent-inputs/<runId>/` 目录已被删除（`ls` 输出里看不到该 runId；其他历史中断任务残留目录属正常）。
- 8.1 没有出现 429。

### 8.3 页面人工确认（可交给用户执行）

浏览器打开 `/create`，上传产品图，走到第 4 步点「Agent 生成整套」，确认：

- 任务进度能持续刷新，不出现 429 或 404。
- 结果页按主图 / 场景图 / 详情图分组显示。
- 结果图是私有的，点「加入资产」后按钮变为「已加入资产」。

## 9. 反向代理与 HTTPS（对外提供时必须）

保持 `APP_BIND_HOST=127.0.0.1`，由宿主机 Nginx 或 Caddy 终止 TLS。Nginx 示例：

```nginx
server {
    listen 443 ssl http2;
    server_name draw.example.com;

    ssl_certificate     /etc/letsencrypt/live/draw.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/draw.example.com/privkey.pem;

    client_max_body_size 64m;

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
```

然后在 `.env` 中设置：

```dotenv
PUBLIC_APP_URL=https://draw.example.com
TRUST_PROXY=1
```

改完 `.env` 必须重建容器让环境变量生效（`restart` 不会重新读取 `.env`）：

```bash
docker compose up -d app worker
curl -fsS "https://draw.example.com/api/health"
```

完成判据：域名 health 返回 `"status":"ok"`；从公网直接访问 `http://<服务器IP>:3001` 不通（防火墙或安全组只放行 80/443）。

## 10. 回滚

本次迁移只新增 `AgentRun` / `AgentShot` 两张表，旧代码会忽略它们，因此**不需要回滚数据库**。回滚只切回旧镜像：

```bash
docker compose stop app worker
# 用第 3 步打好的旧镜像标签替换 <timestamp>
APP_IMAGE=ai-drawing-platform:pre-agent-<timestamp> \
  docker compose up -d --no-build --wait --wait-timeout 180
curl -fsS "http://127.0.0.1:${APP_PORT:-3001}/api/health"
```

若必须恢复数据（例如迁移前已有数据损坏）：先停 `app` 和 `worker`，再用第 3 步的 `postgres-*.sql.gz` 与 `data-*.tar.gz` 在维护窗口恢复，恢复流程见 `docs/DOCKER_DEPLOY.md` 第 6 节。

完成判据：回滚后 health 为 `ok`，`/create` 能正常打开，日志无新的启动错误。

## 11. 本版本已知限制（上线后要盯的点）

- **`app` 保持单副本**：Agent 执行锁 `activeRuns` 在进程内。多副本时同一任务可能被两个副本同时恢复，虽然每张图的幂等键能避免重复扣费，但状态更新会竞争。需要扩容时优先扩 `worker`，或先实现分布式租约。
- **恢复由轮询触发**：`queued` / `planning` / `generating` 任务在进程重启后，靠用户轮询状态接口触发恢复；启动时自动扫描的恢复 worker 还没做。重启后如果用户不再打开页面，任务会停在中间状态。
- **输入目录保留策略**：未完成任务会保留 `/data/uploads/agent-inputs/<runId>/` 以便恢复；终态任务会删除自己的目录。孤儿目录的定期清理还没做，上线后按月检查该目录占用，不要手工删除正在运行任务的目录。
- **reference board 会放大 `jobPayload`**：多张产品图合成后的 base64 会写进每张图的 `GeneratedImage.jobPayload`，套图量大时 PostgreSQL 与 WAL 增长明显。上线后监控数据库卷容量，后续应改为对象存储/文件引用。
- **质检阈值目前写死在代码里**：低于 60 分重绘一次。已配置 Jev 时，重绘只带一句调整重点；未配置或调用失败则沿用质检文字。后台可配置重绘次数仍是后续工作。
- **场景图与详情图在 Agent API 里都记为 `detail`**：前端按顺序映射回场景图/详情图，接口联调时不要按 `scene` 类型去查。
- **Agent 与 Skill 页的旧文案**：页面写着「生成结果自动归档到用户画廊」，实际现在是私有、需手动加入资产。属文案遗留，不影响功能。

## 12. 最终验收清单

全部勾选后才算上线完成：

- [ ] 代码基线校验输出 `BASELINE OK`，迁移文件存在。
- [ ] 已有实例完成数据库、媒体卷、`.env`、旧镜像四项备份。
- [ ] `docker compose up -d --build --wait --wait-timeout 180` 退出码为 0。
- [ ] `migrate` 为 `Exited (0)`，其余四个服务 `healthy`。
- [ ] `/api/health` 返回 `"status":"ok"` 且 `workers >= 1`。
- [ ] `prisma migrate status` 显示 `Database schema is up to date!`，包含 `20260921170000_add_agent_runs`。
- [ ] `AgentRun` 与 `AgentShot` 表存在。
- [ ] 绘图模型列表里存在支持 `imageToImage` 的供应商与模型。
- [ ] 8.1 轮询回归输出只有 `25 404`，无 429。
- [ ] 8.2 冒烟脚本以 `OK` 结束，存在 `completed` 且带 `generationId` 的 shot。
- [ ] 终态任务的 `agent-inputs/<runId>/` 已清理。
- [ ] 对外域名 health 通过，`3001` 端口未直接暴露公网。
- [ ] 用户已知晓：结果图默认私有，需点「加入资产」；`app` 保持单副本。

## 附录 A：升级路径一键命令

```bash
set -euo pipefail
cd /opt/draw-v0.2.1        # 换成实际目录

# 0) 解析真实值
PREV_IMAGE_ID="$(docker compose images -q app | head -n1)"
APP_DATA_VOLUME="$(docker inspect "$(docker compose ps -q app)" \
  --format '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Name}}{{end}}{{end}}')"
test -n "$PREV_IMAGE_ID" && test -n "$APP_DATA_VOLUME"

# 1) 回滚标签 + 备份
mkdir -p backups
docker image tag "$PREV_IMAGE_ID" "ai-drawing-platform:pre-agent-$(date +%Y%m%d-%H%M%S)"
docker compose stop app worker
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  | gzip > "backups/postgres-$(date +%Y%m%d-%H%M%S).sql.gz"
docker run --rm --user 0:0 --entrypoint tar \
  --mount type=volume,source="$APP_DATA_VOLUME",target=/data,readonly \
  --mount type=bind,source="$(pwd)/backups",target=/backup \
  "$PREV_IMAGE_ID" \
  -czf "/backup/data-$(date +%Y%m%d-%H%M%S).tar.gz" -C /data .
cp .env "backups/env-$(date +%Y%m%d-%H%M%S).bak"

# 2) 构建启动（migrate 服务自动迁移）
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 180

# 3) 验证
docker compose ps
curl -fsS "http://127.0.0.1:${APP_PORT:-3001}/api/health"
docker compose exec -T app ./node_modules/.bin/prisma migrate status
docker compose exec -T worker node dist/scripts/worker-health.js && echo "WORKER OK"
```

附录 A 已包含数据库、媒体卷、`.env` 与回滚镜像标签四类备份。

## 附录 B：无界面 Agent 冒烟脚本

保存为 `/tmp/agent-smoke.py`。脚本会登录、自动挑选支持图生图的模型、提交 `1 主图 + 1 详情图`、轮询到终态。

```python
#!/usr/bin/env python3
import argparse
import base64
import json
import mimetypes
import sys
import time
import urllib.error
import urllib.request
import uuid


def call(method, url, token=None, body=None, timeout=60):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(url, data=data, method=method)
    if data is not None:
        request.add_header('Content-Type', 'application/json')
    if token:
        request.add_header('Authorization', f'Bearer {token}')
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, json.loads(response.read().decode() or '{}')
    except urllib.error.HTTPError as error:
        raw = error.read().decode()
        try:
            return error.code, json.loads(raw or '{}')
        except json.JSONDecodeError:
            return error.code, {'error': raw[:500]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--base-url', default='http://127.0.0.1:3001')
    parser.add_argument('--username', required=True)
    parser.add_argument('--password', required=True)
    parser.add_argument('--image', required=True)
    parser.add_argument('--platform', default='taobao')
    parser.add_argument('--timeout', type=int, default=900)
    args = parser.parse_args()
    base = args.base_url.rstrip('/')

    status, login = call('POST', f'{base}/api/user-auth/login',
                         body={'username': args.username, 'password': args.password})
    if status != 200 or 'token' not in login:
        print(f'login failed: {status} {login}')
        return 1
    token = login['token']

    status, providers = call('GET', f'{base}/api/config/providers/image')
    provider = model = None
    for item in providers if isinstance(providers, list) else []:
        for candidate in item.get('models', []):
            capabilities = (item.get('capabilities') or {}).get(candidate) or {}
            if capabilities.get('imageToImage'):
                provider, model = item['provider'], candidate
                break
        if provider:
            break
    if not provider:
        print('no image provider/model with imageToImage capability; configure it in admin first')
        return 1
    print(f'using provider={provider} model={model}')

    status, skills = call('GET', f'{base}/api/prompt/ecommerce-skills', token=token)
    skill_list = skills.get('skills') if isinstance(skills, dict) else None
    skill_id = (skill_list or [{}])[0].get('id', 'ecommerce-product-set')

    mime = mimetypes.guess_type(args.image)[0] or 'image/png'
    if mime not in ('image/png', 'image/jpeg', 'image/webp'):
        print(f'unsupported image type: {mime}')
        return 1
    with open(args.image, 'rb') as handle:
        data_uri = f'data:{mime};base64,' + base64.b64encode(handle.read()).decode()

    payload = {
        'product': '上线冒烟测试商品',
        'productImage': data_uri,
        'productImages': [data_uri],
        'referenceImages': [],
        'platform': args.platform,
        'requirement': '生成 1 张白底主图和 1 张细节图，保持产品外形、颜色和材质。',
        'skillId': skill_id,
        'provider': provider,
        'model': model,
        'count': 2,
        'mainCount': 1,
        'detailCount': 1,
        'width': 1024,
        'height': 1024,
        'webSearch': False,
        'idempotencyKey': f'smoke-{uuid.uuid4()}',
    }
    status, task = call('POST', f'{base}/api/agent/ecommerce', token=token, body=payload)
    if status != 202:
        print(f'agent submit failed: {status} {task}')
        return 1
    run_id = task['id']
    print(f'run={run_id} submitted')

    deadline = time.time() + args.timeout
    while time.time() < deadline:
        time.sleep(5)
        status, task = call('GET', f'{base}/api/agent/ecommerce/{run_id}', token=token)
        if status != 200:
            print(f'poll failed: {status} {task}')
            return 1
        items = [(item.get('imageType'), item.get('status'), item.get('error', '')) for item in task.get('items', [])]
        print(f"status={task.get('status')} items={items}")
        if task.get('status') in ('completed', 'partial', 'failed'):
            break
    else:
        print('timeout waiting for terminal status')
        return 1

    if task.get('status') not in ('completed', 'partial'):
        print(json.dumps(task, ensure_ascii=False)[:2000])
        return 1
    completed = [item for item in task.get('items', []) if item.get('status') == 'completed']
    if not completed:
        print('no completed shot')
        return 1
    if not any('access_token=' in (item.get('imageUrl') or '') for item in completed):
        print('warning: completed images are not private URLs with access_token')
    print('OK')
    return 0


if __name__ == '__main__':
    sys.exit(main())
```

## 附录 C：故障定位

| 现象 | 先看什么 | 常见原因 |
| --- | --- | --- |
| `up --wait` 超时 | `docker compose ps`、`docker compose logs --tail=200 migrate` | 数据库未就绪；迁移失败；镜像构建失败 |
| health 503 且 `"redis":"unavailable"` | `docker compose logs redis`、`.env` 的 `REDIS_URL` | Redis 未启动或连接串错误 |
| health 503 且 `"worker":"unavailable"`、`workers=0` | `docker compose logs worker`、`docker compose exec -T worker node dist/scripts/worker-health.js` | worker 崩溃、Redis 不通、并发配置加载失败 |
| app 反复重启 | `docker compose logs --tail=200 app` | 密钥缺失；`API_CONFIG_ENCRYPTION_KEY` 与库内密文不匹配；端口占用 |
| `migrate` 退出码非 0 | `docker compose logs migrate` | 迁移历史冲突或数据库不可达；不要自行 `migrate reset`，先报告 |
| Agent POST 429 | `GENERATE_RATE_LIMIT`、`.env` | 触发生图准入限流；等待窗口或调高配置 |
| Agent GET 状态 429 | 路由中间件顺序 | 回归问题：轮询不应占用生图限流，报告并按第 8.1 步留证 |
| Agent POST 400（provider/model） | 第 7 步的模型核对命令 | 没有配置支持图生图的绘图模型 |
| 任务停在 `queued` / `planning` / `generating` | `docker compose logs --tail=200 app`；确认该 run 的输入目录存在 | 进程重启后需要一次状态轮询触发恢复；输入目录被误删则无法恢复 |
| Agent 报 `Agent product inputs are no longer available` | `/data/uploads/agent-inputs/<runId>/` | 运行期间目录被清理；不要手工删除未完成任务目录 |
| 磁盘告警 | `df -h`、`docker system df`、PostgreSQL 卷大小 | `jobPayload` 图片膨胀；先扩容并报告，不要删卷 |
