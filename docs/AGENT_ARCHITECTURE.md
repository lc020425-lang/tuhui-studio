> 2026-10-25 框架更新：本文件描述历史电商批量 Agent，与当前 /agent 对话模块不同。当前实现以 AGENT_RUNTIME.md 为准，不据此恢复旧功能。

# 作图 Agent：现状、目标与技术架构

> 项目：`draw-v0.2.1`  
> 部署目标：Ubuntu 24.04.4 LTS 多用户服务器  
> 用户形态：打开网页即可使用，无需安装任何客户端软件

## 1. 目标

一句话：**普通用户打开网页就能用，一句话 + 产品图，出一套能卖的图。不用装任何软件。**

| 目标 | 含义 |
| --- | --- |
| 多用户服务器 | Ubuntu 24.04，浏览器即用，账号 / 额度 / 画廊隔离 |
| 作图 Agent | 一人一句提示词，出多张产品图（主图 + 场景 + 详情） |
| 做好图 Agent | 对照产品事实和转化标准质检，不行就改 prompt 重出 |
| 模型 | 规划用后台语言模型（多模态看图）；出图用 gpt-image-2。API 不能一键多图，由 Agent 拆任务多次调用 |
| Skill | 提升效果，后台热更新，方便升版本 |
| 联网搜索 | 开始时可勾选；查该品类在该平台的爆款风格，并把参照图带回来。配置进管理后台，不写 `.env` |
| 大框架钉死一套图 | 先定套图结构（槽位），再按槽位出小图 |
| JEV | 阶段门：人选方向 / 试样，后面还要有评分门 |
| 不走本机代理 | 不用 Yan Agent / Codex / `127.0.0.1:8787` |

明确不做：把 Yan Agent 桌面端改成 Linux 多用户服务。那是本机编码 Agent，不是这个产品。

## 1.1 本轮落地结果（2026-09-21）

原文第 2～5 节记录的是接入前基线。当前已经把主链路接通：

- `/create` 的“Agent 生成整套”会调用 `/api/agent/ecommerce`，服务端统一拆分并执行整套任务；旧嵌入构建仍保留兼容路径。
- `AgentRun` / `AgentShot` 已落库，带用户隔离、项目/方案索引、请求幂等键、每张图状态、重试次数、质检分数和结果快照。
- 产品事实图、试样图会写入上传存储；多张输入会合成 reference board 传给现有单图 Provider。中间图默认私有，用户手动加入资产后才进入资产流。
- 生成图会经过已有产品图质量评审，低于 60 分最多自动重绘一次；Planner 结果会校验数量、尺寸、类型、标签和 Campaign Style Lock。
- Agent 创建任务使用生图限流；任务轮询 GET 不占用生图额度。Skill 远程导入会先标准化、去重并按 ID 覆盖。
- 部署流水线已包含 `prisma generate` 和 `prisma migrate deploy`，新增迁移为 `20260921170000_add_agent_runs`。

当前已具备启动扫描恢复与输入目录孤儿清理。仍需单独建设的生产能力：Provider 原生多图输入、产品事实与成图的一致性评分、全局 Agent 并发/取消和费用账本。现阶段任务轮询会恢复 `queued` / `planning` / `generating` 任务；生成中的每张图已经持久化 Provider `generationId`、attempt 和幂等键，可在恢复时复用原任务，避免重复扣费。现有通用生图队列仍会把 reference board 的 data URI 写入每个 `GeneratedImage.jobPayload`，多图套图上线后应改成对象存储/文件引用，避免数据库和 WAL 被重复图片字节放大。

> 上线执行手册（可直接交给服务器上的 Codex）：[`docs/AGENT_GO_LIVE.md`](AGENT_GO_LIVE.md)

---

## 2. 现在实际状态

平台层已经能上服务器；Agent 层是两套没接好的半成品。

### 2.1 已经能用

- 多用户：登录、权限、额度、画廊
- 后台：语言模型、绘图模型、Skill JSON、站点设置里的联网搜索
- 出图队列：`app` + `worker` + Redis + PostgreSQL
- Ubuntu 24.04 Docker 部署文档和脚本
- 用户只需要浏览器

### 2.2 现在其实有两条链路，没合成一个 Agent

```text
用户浏览器
    │
    ├─ /create  当前主界面（真正在用）
    │     ① 多模态出 3 条方向（可勾选联网搜索）
    │     ② 人选 1 条方向          ← JEV choice
    │     ③ 出试样，人选 1 张      ← JEV choice
    │     ④ Suite Pack 拆主图/场景/详情
    │     ⑤ 前端一张张调生图接口
    │
    └─ /api/agent/ecommerce  后端编排（前端没调用）
          ① 多模态看产品图 + 可选风格调研
          ② 后台语言模型精修 JSON 计划（失败则静默回退）
          ③ 服务端并发调绘图模型
          ④ 结果进画廊
          任务存在内存 Map，重启即丢
```

`/create` 标了「Agent 模式」，实际是人工向导，不是闭环 Agent。  
`createEcommerceAgentTask()` 只在 API 里，页面没有用。

### 2.3 各层现在干什么

| 层 | 代码位置 | 现状 | 成熟度 |
| --- | --- | --- | --- |
| 套图框架 | `backend/src/services/suitePack.ts` | 钉死 main / scene / detail 槽位，带 version | 骨架可用 |
| JEV | `suitePack.ts`、`jevAdjust.ts` | 人选仍是 `choice`；低于 60 时 Jev 只选一个重绘重点。`noul` 未接 | 调整门已接 |
| Skill | 后台 JSON，`ecommerce_agent_skills` | 注入分析重点 / 任务拆分 / 质量规则 | 可用 |
| 联网搜索 | `backend/src/services/trendSearch.ts`、`mcp/tools.ts` | 编排器内置，后台配 Key；不是 Codex MCP | 可用 |
| 作图 Agent | `backend/src/services/agentOrchestrator.ts` | 后端有，前端没用；任务不落库 | 半成品 |
| 做好图 Agent | `visionPrompt.ts` 评审提示词 | 出图后不质检不重绘 | 没有 |
| 规划模型 | `loadLanguageModelConfig` + `requestLanguageChat` | 已改走后台默认语言模型，不再走本机 Codex | 刚切完 |
| 创作页 | `frontend/src/pages/CreateStudioPage.tsx` | 向导：方向 → 试样 → 套图 | 在用，但不是 Agent |
| 电商套图页 | `frontend/src/pages/ProductSuitePage.tsx` | 多模态出 prompt，再由用户点生成 | 在用，不是闭环 |

### 2.4 关键结论

- **绘图平台**：可以当多用户作图网站用。
- **作图 Agent**：有骨架，能内部试用，还不是成品。
- **做好图 Agent**：还没做。
- **正确底座**：继续二开本仓库，不要改 Yan Agent。

---

## 3. 目标技术架构

保持现有平台，把 Agent 收成一条服务端编排。用户只点一次。

```text
                    管理后台（唯一配置面）
         语言模型 │ 绘图模型(gpt-image-2) │ Skill │ 联网搜索
                              │
                         站点配置库
                              │
用户 ──浏览器── /create ──► 作图 Agent 编排器 ──► PostgreSQL 任务表
                              │
              ┌───────────────┼───────────────┐
              ▼               ▼               ▼
         可选风格调研     多模态看图      套图 Pack
         (平台×品类       产品事实        槽位+JEV
          爆款风格         风格参照)
              │               │               │
              └───────────────┴───────┬───────┘
                                      ▼
                              规划模型（JSON 计划）
                                      │
                                      ▼
                              绘图模型 × N 张
                                      │
                                      ▼
                              做好图 Agent（质检）
                                 过 → 画廊
                                 不过 → 改 prompt 重出（有上限）
```

### 3.1 两个 Agent 的分工

**作图 Agent（Director）**

- 输入：产品图、需求、平台、Skill、是否搜索。
- 输出：一套槽位任务（主图 / 场景 / 详情）+ 每张 prompt。
- 规则：不碰 shell、文件、密钥；搜索结果只当风格类型，不抄爆款商品。

**做好图 Agent（Reviewer）**

- 输入：原产品图 + 生成图 + Skill 质量规则。
- 输出：通过 / 失败原因 / 修订 prompt。
- 失败则回到绘图模型，次数由后台配。

### 3.2 大框架 + 小图

1. **Pack（大框架，可版本升级）**  
   `ecommerce-product-set@v1`：槽位、数量范围、依赖、JEV 门。升版本加 `v2`，旧任务仍按旧 version 跑。
2. **Skill（效果策略，后台改）**  
   分析重点、任务拆分、质量规则。不改代码就能调效果。
3. **Shot（小图）**  
   每张一次 gpt-image-2。因为接口不能一键多图，编排器负责拆和聚。

### 3.3 JEV 建议建成这样

| 门 | 阶段 | 作用 |
| --- | --- | --- |
| `choice` | 方向、试样 | 人必须选一个，再往下 |
| `score` | 出图后 | 做好图 Agent 打分，低于阈值重出 |
| `noul` | 终检 | 无未解释失败才能归档画廊 |

`/create` 可以保留「逐步确认」；另外加「一键 Agent」：choice 用默认 / 自动选最优，score / noul 全由做好图 Agent 跑。

### 3.4 配置全部进后台

| 配什么 | 后台位置 |
| --- | --- |
| 规划用语言模型 | 供应商 / 默认语言模型 |
| gpt-image-2 | 绘图模型 |
| Skill | Agent 与 Skill |
| Tavily / Brave Key | 站点设置 → 联网搜索 |
| Jev Key | 站点设置 → Jev 调整 |
| 最大重绘次数、是否默认搜索 | 站点设置或 Agent 编排卡 |

不写进仓库文件，方便升版本。

### 3.5 部署形态

- 系统：Ubuntu 24.04.4 LTS
- 方式：Docker Compose（`app` + `worker` + PostgreSQL + Redis）
- 入口：Nginx / Caddy HTTPS 反代到 `127.0.0.1:3001`
- 用户：只访问域名，登录后进入 `/create`
- 参考：`UBUNTU_DEPLOY.md`、`docs/DOCKER_DEPLOY.md`、`deploy-ubuntu.sh`

---

## 4. 现状 vs 目标

| 项 | 现在 | 目标 |
| --- | --- | --- |
| 用户安装 | 不需要（平台已做到） | 不需要 |
| 一句话多图 | 向导分步，前端自己拆 | 服务端一次编排 |
| `/create` 接 Agent API | 未接 | 主入口 |
| 任务持久化 | 内存，重启丢失 | 数据库，可恢复 |
| 做好图闭环 | 无 | 质检 + 限次重绘 |
| JEV | 人选 + 出图后选调整重点 | choice + score + noul；`noul` 仍未接 |
| Pack 升版本 | 有 version 字段 | 真正按 version 演进 |
| Codex / Yan Agent | 规划层已去掉 | 保持去掉 |
| 多用户 Ubuntu | 文档和脚本已有 | 用这个底座上线 |

---

## 5. 落地顺序

1. `/create` 一键走 `/api/agent/ecommerce`，任务写入数据库。
2. 接做好图 Agent（score 门 + 限次重绘）。
3. 把 JEV 和 Pack 版本做成可升级框架，Skill / 搜索继续只走后台。

不另起炉灶，不把 `D:\Yan Agent` 或 `ViaTumLab/YAgent` 作为服务器底座。
