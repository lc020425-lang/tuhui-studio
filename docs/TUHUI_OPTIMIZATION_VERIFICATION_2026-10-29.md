# TUHUI 优化方案证据复核与测试基线

> 日期：2026-10-29｜角色：QA｜范围：现有源码复核、指定既有 mock/unit 测试与无产物类型检查。
> **复核决策：优化方案可交付，不是代码可发布。没有实施修复或部署；T01—T05 全部未实施。**

## 1. 输入、基线与操作约束

- 完整读取 `docs/TUHUI_OPTIMIZATION_REQUIREMENTS_2026-10-29.md` 和 `docs/TUHUI_整体架构与功能优化方案_2026-10-29.md`（交接时372行）。
- 工作区：`E:/workbuddyai-work/tuhui/ai-drawing-platform`；只读核对 HEAD 为 `78f8de4`。
- tracked diff SHA-256：`7b3ed16d617a26872b74797eab23b741f59c11ae3c60f692eed26aa2fc6a8c5b`，与主理人给定基线一致；不代表未跟踪文件校验。
- 原有约32项未提交改动属于历史工作，不计入本轮。QA仅新增本核验文档并修改主报告；未改业务、配置、测试、锁文件。
- 不读取 `.env` 或真实 key；不连 DB、Redis、互联网或付费模型；不安装依赖、不执行 git 写入、Docker、迁移、构建或部署。
- 仅运行预检且经主理人批准的既有白名单；未新增测试、复现脚本或临时配置。缺口无现成覆盖时只标静态结论和未来补测。

## 2. 关键证据独立复核

以下“静态确认”只确认实现及可推演路径，**均未新增测试动态复现缺口，不证明生产已发生或已被利用**。

| 编号 | 当前源码与行号 | 独立复核结论与限定 |
|---|---|---|
| F01 | `backend/src/services/agent/provider-stream.ts:42-45,88-94,190-193,249-269,275-291` | activity/source不置firstDelta，只有正文解除默认3秒计时；超时无正文会走一次性fallback。非SSE提取器没有Responses output形状。重复执行成本属于静态风险，未向真实上游重发。 |
| F02 | `backend/src/services/agent/provider-adapters.ts:205-217`；`provider-stream.ts:63,88-109,129,251-256` | 顶层error已有处理；completed能识别，但EOF返回ok不要求completed，嵌套response.failed/incomplete无专门处理。已出正文后的异常不补发保护应保留。 |
| F03 | `backend/src/services/agent/turn-service.ts:219-229`；`provider-adapters.ts:34-88`；`backend/src/services/languageClient.ts:163-186,204-220` | 无参考图片时传auto；OpenAI messages切Responses，无模型能力门控；Gemini/Anthropic流请求忽略搜索，fallback携auto会被协议校验拒绝。实际供应商支持情况未测。 |
| F04 | `backend/src/services/agent/provider-adapters.ts:155-168`；`turn-service.ts:221-234,273-295,454-458`；`session-service.ts:163-182,225-250` | 单个search sources仅find首条；open_page只有activity；应用检索/fallback未汇入sources。正文尾部Markdown可保存并回读，但最多8条，无结构化来源类型/时间。不能说完全没保存。 |
| F05 | `backend/src/services/agent/tool-parser.ts:104-141`；`turn-service.ts:454-458`；`frontend/src/components/agent/AgentMessageList.tsx:21-43` | marker过滤只处理IMAGE_GEN；footer只追加；前端正文原样文本显示。annotation未变正文不等于正文裸URL被移走。 |
| F07 | `frontend/src/store/agentEventReducer.ts:10-21,43-56`；`agentStore.ts:312-342,399-409`；`backend/src/services/agent/session-events.ts:9-22` | 已有ID/offset去重及终态不回streaming；但终态快照可覆盖另一个终态，无revision裁决。offset是客户端JS字符串length累计，不是服务端权威偏移；snapshot不显式清activity。 |
| F08 | `backend/src/routes/video.ts:208-222,343-355,418-455,459-503,526-545` | 每次POST新UUID，先本地预占再远端create；受理后持久化失败返回503。仅在remote ID尚未保存时才落入重启queued清理窗口，不是所有持久化失败都必然丢ID；重复创建/误退款为未动态复现风险。 |
| F09 | `backend/src/routes/config.ts:251-257,402,637-649,847-851`；`frontend/src/components/admin/ProviderEditor.tsx:61-76` | serialiseProvider把decrypt后的apiKey放入管理员列表响应与编辑状态；authMiddleware已有管理员鉴权。是最小回传缺口，不是匿名越权、未加密存储或已泄漏事故。 |

- 恢复机制应保留：`frontend/src/store/agentTurnController.ts:7-16`已有初次详情读取、可见时10秒补偿、断流后3秒重连、卸载断传输而不取消任务。
- 密钥防误报：`backend/src/routes/admin.ts:845-851`旧用户image-api-keys GET/PUT均410退役；`backend/src/utils/apiKeyCrypto.ts:26-61`已有AES-256-GCM；`config.ts:315-324`已有空值/掩码保留原密钥机制。
- 主报告F06/F10—F17未逐项独立复现或做完整源码审计；本轮重点证据复核不冒充全仓安全认证。

## 3. 实际执行结果

环境为 Node `v22.22.2`、两端现有 Vitest `4.1.11`、TypeScript `5.9.3`；未使用npm运行，未查询npm版本。首轮测试无失败，未修测试或循环重跑。

| 端/既有测试文件 | 通过 | 失败 | 跳过 | 覆盖边界 |
|---|---:|---:|---:|---|
| backend/tests/languageClient.test.ts | 10 | 0 | 0 | outboundFetch mock；请求形状、JSON降级、单帧活动/来源与脱敏 |
| backend/tests/agentProviders.test.ts | 21 | 0 | 0 | 三协议mock流、UTF-8/CRLF分片、既有fallback/首字超时/取消 |
| backend/tests/agentChatStateMachine.test.ts | 10 | 0 | 0 | 内存Prisma、语言/生图/events mock；轮次终态和指定生图路由 |
| backend/tests/agentWebResearch.test.ts | 2 | 0 | 0 | 注入env/fetch，imageStorage mock；页面和图片筛选 |
| backend/tests/languageModelConfig.test.ts | 5 | 0 | 0 | 传入fixture配置的选择/歧义拒绝，不查询真实配置 |
| frontend/tests/agentSse.test.ts | 1 | 0 | 0 | 全局fetch stub，重复eventId去重 |
| frontend/tests/agentEventReducer.test.ts | 8 | 0 | 0 | 纯reducer，已有offset/终态/图片合并边界 |
| frontend/tests/agentWorkspace.test.tsx | 8 | 0 | 0 | store动作mock，jsdom组件交互；不是真浏览器 |
| frontend/tests/agentAccountIsolation.test.ts | 9 | 0 | 0 | API/传输mock，切号、旧回调与详情失败隔离 |
| frontend/tests/agentTurnController.test.ts | 2 | 0 | 0 | mock API与虚拟计时器，补偿/卸载/重连 |
| frontend/tests/pollDelay.test.ts | 4 | 0 | 0 | 可见性与失败退避纯计算 |
| **指定集合合计** | **80** | **0** | **0** | **11文件；不计算全系统覆盖率或全量通过率** |

- 后端：5文件48条通过，Vitest 20.11秒，内联包装25.641秒；前端：6文件32条通过，Vitest 4.78秒，包装7.103秒；两端显式退出码均0。
- 两端API实际计数均为 `realFailed=0`、`failedModules=0`、`unhandled=0`、`pending=0`；未仅依赖ctx.close默认退出码。
- 后端/前端普通 `tsc --project ... --noEmit`均无类型诊断、退出码0。首跑终端耗时19/13秒；为输出明确退出码只读复记一遍，耗时8.625/11.290秒、signal=null。
- 主tsconfig的src类型通过不等于测试文件、构建、前端配置引用项目或运行功能通过；未使用 `-B`，未生成构建dist。
- 后端出现envFile弃用及punycode弃用警告；envDir:false同时指定，未发生API不兼容阻塞。未为警告修改依赖或配置。
- `frontendStatic.test.ts`因临时文件/本机端口副作用主动未选（1文件4用例），不计入Vitest跳过数0；其他未选测试亦不进入以上分母。

## 4. 可复制安全命令与结果取证

以下与本次两端内联执行参数/退出规则一致，只加载既有vitest配置；不保存新脚本。每条长命令后台运行后收集完整输出，不sleep轮询。

```bash
node --input-type=module -e "process.env.LOG_TO_FILES='false'; const began=Date.now(); let ctx; try { const {startVitest}=await import('file:///E:/workbuddyai-work/tuhui/ai-drawing-platform/backend/node_modules/vitest/dist/node.js'); ctx=await startVitest('test',['tests/languageClient.test.ts','tests/agentProviders.test.ts','tests/agentChatStateMachine.test.ts','tests/agentWebResearch.test.ts','tests/languageModelConfig.test.ts'],{root:'E:/workbuddyai-work/tuhui/ai-drawing-platform/backend',config:'E:/workbuddyai-work/tuhui/ai-drawing-platform/backend/vitest.config.ts',configLoader:'runner',watch:false,run:true,cache:false},{envFile:false,envDir:false,optimizeDeps:{noDiscovery:true,include:[]}}); const modules=ctx.state.getTestModules(); const counts={passed:0,failed:0,skipped:0,pending:0}; for(const m of modules) for(const t of m.children.allTests()) counts[t.result().state]++; const unhandled=ctx.state.getUnhandledErrors().length; const failedModules=modules.filter(m=>m.state()==='failed').length; const realFailed=ctx.state.getCountOfFailedTests(); process.exitCode=(process.exitCode||0)||((realFailed||counts.failed||counts.pending||unhandled||failedModules||modules.length!==5||counts.passed===0)?1:0); console.log('QA_RESULT '+JSON.stringify({node:process.version,modules:modules.length,counts,realFailed,failedModules,unhandled,elapsedMs:Date.now()-began,exitCode:process.exitCode})); } catch(error) {process.exitCode=1; console.error('QA_BLOCKED',error);} finally {if(ctx) await ctx.close();}"
node --input-type=module -e "process.env.LOG_TO_FILES='false'; const began=Date.now(); let ctx; try { const {startVitest}=await import('file:///E:/workbuddyai-work/tuhui/ai-drawing-platform/frontend/node_modules/vitest/dist/node.js'); ctx=await startVitest('test',['tests/agentSse.test.ts','tests/agentEventReducer.test.ts','tests/agentWorkspace.test.tsx','tests/agentAccountIsolation.test.ts','tests/agentTurnController.test.ts','tests/pollDelay.test.ts'],{root:'E:/workbuddyai-work/tuhui/ai-drawing-platform/frontend',config:'E:/workbuddyai-work/tuhui/ai-drawing-platform/frontend/vitest.config.ts',configLoader:'runner',watch:false,run:true,cache:false},{envFile:false,envDir:false,optimizeDeps:{noDiscovery:true,include:[]}}); const modules=ctx.state.getTestModules(); const counts={passed:0,failed:0,skipped:0,pending:0}; for(const m of modules) for(const t of m.children.allTests()) counts[t.result().state]++; const unhandled=ctx.state.getUnhandledErrors().length; const failedModules=modules.filter(m=>m.state()==='failed').length; const realFailed=ctx.state.getCountOfFailedTests(); process.exitCode=(process.exitCode||0)||((realFailed||counts.failed||counts.pending||unhandled||failedModules||modules.length!==6||counts.passed===0)?1:0); console.log('QA_RESULT '+JSON.stringify({node:process.version,modules:modules.length,counts,realFailed,failedModules,unhandled,elapsedMs:Date.now()-began,exitCode:process.exitCode})); } catch(error) {process.exitCode=1; console.error('QA_BLOCKED',error);} finally {if(ctx) await ctx.close();}"
node E:/workbuddyai-work/tuhui/ai-drawing-platform/backend/node_modules/typescript/bin/tsc --project E:/workbuddyai-work/tuhui/ai-drawing-platform/backend/tsconfig.json --noEmit
node E:/workbuddyai-work/tuhui/ai-drawing-platform/frontend/node_modules/typescript/bin/tsc --project E:/workbuddyai-work/tuhui/ai-drawing-platform/frontend/tsconfig.json --noEmit
```

- runner避免配置bundle落盘；cache关闭，依赖自动扫描关闭，LOG_TO_FILES=false阻止logger创建文件日志；envFile/envDir双禁用环境文件加载。
- 前端显式读取vitest.config.ts，不导入会读backend/.env的vite.config.ts；jsdom默认不下载组件图片，选定动作/网络均按预检mock。
- Vitest任意失败、未处理错误、待完成、模块缺失或零通过均显式非0；初始化/API选项不兼容记录QA_BLOCKED，不安装或换入口绕过。
- 类型退出码取证实际用内联 `spawnSync(process.execPath,[绝对tsc路径,'--project',绝对配置路径,'--noEmit'],{stdio:'inherit'})`，输出 `r.status/r.signal` 并将status透传为进程退出码；没有新增脚本。

## 5. 未执行边界与未来补测（非本轮实施）

| 补测对象 | 未来隔离断言；当前结论 |
|---|---|
| F01/F02 | 工具活动持续>3秒仅一次POST；嵌套failed/incomplete与无终态EOF不假成功，partial不补发；本轮仅静态确认。 |
| F03 | 四协议、未知模型别名、auto/required/图片组合能力矩阵；本轮fixture不证明真实模型已联网。 |
| F04/F05 | 12来源/open_page/fallback/应用检索数量对账，正文URL跨片移到尾部，done与刷新一致；未动态覆盖。 |
| F07 | 终态冲突、乱序及同长不同正文快照、snapshot清activity；已有“终态不回streaming”通过不覆盖这些场景。 |
| F08 | 远端accepted→保存ID失败→重启→同键重试，只创建一次；另测ID已保存窗口；本轮未连DB/视频供应商。 |
| F09 | 管理员GET/编辑DOM/日志不含完整fixture密钥、空值保存保留；本轮未访问真实后台或读取真实key。 |
| F06/F10及其他 | 取消与提交竞态、真实事务并发/撤权、DB/Redis恢复、多实例、附件清理、增量迁移与备份回退；需另行批准。 |

- 全量测试、构建、lint、真实浏览器/移动设备、DB/Redis、真实供应商协议/质量/计费、部署、生产容量和恢复演练全部未执行；不声称功能可用或安全问题已修复。
- 主报告修辞校正：产品输入已对齐技术栈，陈旧AntD说明来自README；F07明确JS字符串长度；F08限定remote ID保存前失败窗口，非所有保存失败必丢ID；8.1撤去可被误当本轮命令的裸npm测试/构建，未来回归标注另行核准。
- **交付准入**：证据等级、保留项、风险与五工作包足以进入用户方案评审；**发布准入不成立**，须另行授权实施、补测和真实环境验收。

## 6. 全量实施后的独立 QA 阶段（增量，2026-10-29）

> 第1—5节为“仅方案”阶段历史，不代表本节最新实施或验收状态。本节依据后续用户“全量优化修复”授权记录；保留旧失败过程，不用定向通过冒充全系统完成。本轮执行已收尾，最终分层证据见 6.6—6.7；发布门禁仍未全过，不部署。

### 6.1 隔离与运行器

- QA只编辑测试、测试入口、CI与本文，不编辑业务 `src` 或 Prisma schema/迁移，不改依赖或锁文件，不读取真实 `.env`/密钥，不调用付费供应商。
- 两端 `npm test` 指向各自 `tests/run-safe-tests.cjs`，前端可独立打包；通过 Vitest Node API 显式指定 `vitest.config.ts`、`configLoader:'runner'`、`envDir:false`、禁依赖扫描、关闭缓存及 watch。Windows 使用 threads，Linux 使用 forks。测试环境只继承系统/宿主安全 hook 精确白名单，其余业务凭据不继承，JWT/加密测试密钥运行时随机生成。
- 测试结果通过 IPC 回传真实模块与用例计数；父进程无摘要、零用例、失败模块、pending、unhandled 或子进程非0退出均不能判通过；foundation 的目录与 `requireNoSkipped` 参数传入子进程，不再使用伪造的 `total:1` 摘要。
- 原 Windows forks 尝试为0用例、1未处理 worker 错误、exit1，保留为运行器失败。早期前端 Vite/esbuild 启动失败也未计成功；修复子进程环境/安全 hook 上下文后才取得实际用例计数。未禁用安全 hook 或通过真实 `.env` 兜底。
- 去除 `outboundProxy.test.ts` 直接 dotenv 读文件，使用随机fixture；`queueReliability.test.ts` mock `dotenv/config`；foundation使用 `os.tmpdir()` 固定前缀及非链接白名单、相对client输出，SQLite结果不能代替PostgreSQL证据。
- 安全runner `node --test backend/tests/safeRunner.test.cjs`：9/9通过，0失败/跳过，exit0（`ulkMlU`）；CI合同：15/15通过，failedModules/pending/unhandled/skip均0，exit0（`DBKS9p`）。CRLF仅在合同测试读取requirements时归一，不修改安全扫描器或降低baseline。

### 6.2 前端完整回归与失败历史

| 执行阶段 | 实际结果 | 退出码与限定 |
|---|---|---|
| F09旧fixture与能力断言首次定向 | 原34条中23过/11失败，随后31过/3失败 | exit1；旧明文回填、掩码回传、能力新增字段/文案冲突，未删用例 |
| 修正后的管理员定向 | 原34条全部通过；再增1条显式web_search正负例后35/35 | exit0，failedModules/pending/unhandled/skip均0（`qy2gPB`） |
| 前端完整第一轮 | 57文件501/501通过 | exit0（`3Ikjl0`），stderr有2条jsdom XHR AggregateError，不按干净通过处理 |
| 漏mock定位 | 六文件46条44过/2失败 | exit1（`eQHaOe`），硬拦截定位 `/api/prompt/options` 与 `/api/user-auth/me`；分别补 `conversationWorkspace`、`workspaceResultDelivery` 的显式fixture |
| 前端完整第二轮 | 57文件498过/3失败 | exit1（`Yeua1J`）；QA新setup守卫在Node环境引用不存在的XMLHttpRequest，非产品缺陷，已加typeof保护 |
| 守卫定向复核 | adminTypes两条、accountTypes一条共3/3 | exit0（`FcsyZq`），stderr空，不将498+3相加伪装单次全绿 |
| 主理人明确批准的最终完整复验 | **57文件501/501通过，0失败/跳过/pending/unhandled，failedModules0** | **exit0（`j32u9d`），stderr空，真实IPC摘要一致；之后不再重复全量** |

- F09用例保留显示/隐藏、留空保存、明确clear和替换流程，但不再要求把已存密钥回填到DOM/状态。新增实际渲染：未知别名+显式nativeWebSearch+verified/匹配protocol/checkedActions=`web_search`启用；错误动作`nativeWebSearch`或GPT样名称但未验证均不能自动启用。
- `frontend/tests/setup.ts` 对未mock的XMLHttpRequest硬失败，不返回伪成功响应。上述两个旧fixture补全后，最终完整复验无漏出XHR错误。
- 前端独立 `tsc --project frontend/tsconfig.json --noEmit` exit0（`xkVH8r`）；全端ESLint187文件0errors/114warnings、exit0（`6rv39K`），实施前111warnings，差值+3；未关闭规则，不能称零告警。

### 6.3 无删除构建与浏览器fixture

- 用户明确允许输出到全新的验证目录，既有 `frontend/dist` 不删除、不改写；原 `vite.config.ts` 的build分支已与开发代理环境读取分离。本次 `cwd=frontend`，Vite API显式 `envDir:false`、`emptyOutDir:false`，使用原配置构建2133modules、exit0（`vhNgfF`）。这是**非清理验证构建**，不是声称默认清空dist路径已经通过。
- 保留产物：`.verify-full-20261029/frontend-dist-xgYIU1/`。构建命令核心为 `build({root,configFile:root+'/vite.config.ts',configLoader:'runner',envDir:false,build:{outDir:新目录,emptyOutDir:false}})`。
- 浏览器脚本 `frontend/tests/full-optimization-browser.cjs` 使用既有Playwright，静态服务仅绑定随机 `127.0.0.1` 非3001端口；所有API为本次fixture，外部请求一律中止，不安装浏览器或依赖。
- 实际命令：`PLAYWRIGHT_MODULE_DIR="C:/Users/33008/.workbuddy-ai/binaries/node/versions/22.22.2-6/node_modules/@playwright/cli/node_modules/playwright" node frontend/tests/full-optimization-browser.cjs "E:/workbuddyai-work/tuhui/ai-drawing-platform/.verify-full-20261029/frontend-dist-xgYIU1"`。
- **320/390/1440三视口全部通过**（`dHT6ve`；新增抽屉截图取证 `hI9sX6` exit0）：工作台无横向溢出、任务抽屉在视口内、unknown_acceptance无假取消/自动重试、筛选/刷新为GET、Escape归焦、跳原视频页面；每视口写请求0、外部请求0、pageerror0。
- `qa-browser-results.json` 保存断言结果；`qa-browser-320/390/1440.png`为导航后的页面布局；`qa-task-drawer-320/390/1440.png`为实际打开的任务抽屉截图。两类截图证明范围分开，不以导航后截图证明抽屉。
- Agent停止后图片继续、管理员密钥DOM本轮浏览器未执行，依据unit证据，不能冒充真实浏览器端到端覆盖；不使用陈旧 `mobile-layout.cjs` 的AntD选择器作为本轮证据。

### 6.4 两库扩展迁移（真实PostgreSQL）

- 仅使用主理人已创建的独立PostgreSQL `127.0.0.1:58668`：`tuhui_agent_verify_full`初始空库；`tuhui_agent_verify_upgrade`仅17条旧迁移/schema、无真实业务行。Redis独立 `127.0.0.1:58137/0`；未访问业务3001/5432/6379。
- `backend/tests/integration/verify-migrations.cjs` 只接收显式 `AGENT_VERIFY_ISOLATED=true`、测试前缀数据库、独立回环端口与public schema；Prisma CLI在自建临时目录中仅复制schema/migrations、不含.env，显式 `--schema`，发现环境文件加载提示即拒绝。
- fresh（`0vbNvv`）与upgrade（`8SzKEu`）：各自 **validate、migrate deploy、重复deploy全部exit0**，脚本exit0；不执行reset/down migration/db push，不重复运行已完成的fresh流程。
- upgrade断言旧列类型、默认值、nullability完全一致；合成SiteConfig值、旧Agent正文/trace、fixture密文字串原样保留；新增revision/textOffset默认为0、requestHash为null，视频NULL requestKey允许两行；重复deploy后schema不变。仅合成验证行，无恢复真实用户数据。
- CI保留原build/unit/security/updater门禁，增加两端lint、独立动态端口PG/Redis、空库与旧迁移序列构造升级、SQLite foundation及真实PG运行时集成。CI配置合同通过不等于GitHub实际workflow已运行。

### 6.5 后端完整回归、运行时及安全门禁（分项，未整体放行）

- 已获准稳定范围旧fixture诊断（`kvcRqZ`）：7文件68/68通过、0失败/跳过/pending/unhandled、failedModules0、exit0；包括AgentProviders21、SearchSafety11、Cancel6、StateMachine10、quota8、videoRoute9、videoLifecycle3。stderr仅既有punycode弃用警告；此为定向测试，不替代完整后端。
- Agent另外发现4文件31条24过/7失败（原能力/model deepEqual/附件Prisma旧fixture），QA仅补tests后独立复验 `kUFNP5`：4文件31/31通过，failedModules/pending/unhandled/skip均0、exit0；包含Agent新增13条原样全过。languageClient显式maxToolCalls与verified web_search、ModelConfig能力/未验证记录、附件元数据查询/父revision CAS/动作级提交均有断言；不删原用例或放宽生产。
- 后端构建 `npm --prefix backend run build`（`fm1wLj`）：tsc exit0、stderr空，不清理dist。后端全端ESLint（`ruuiHY`）241文件、0errors/288warnings、exit0；相较实施前241warnings为+47，新增core测试any占明显部分，不称零告警或降低规则。
- 后端完整第一轮（`ggDQlT`）：Windows native线程进程退出 `3221225477 / 0xC0000005`，无最终IPC摘要，父进程exit1；不构造虚假计数。随后Windows完整入口按真实发现测试文件每8文件新Node进程隔离，仍全部用例、同安全配置/threads，不排除失败文件，缺summary即记录并失败，Linux原forks不变。
- 后端完整第二轮（`oaKphz`）：**87文件、1245条收集、1211通过/27失败/7跳过、pending0/unhandled0、failedModules4，exit1，missingSummaryFiles为空**。7跳过为默认foundation opt-in：accountDeletion6和platform1，未计作通过。27失败为画廊旧fixture24条与Windows symlink EPERM3条，不能称后端全量通过。
- 第一轮另外旧fixture：accountRegression缺chatAttachment表、generationSubmission缺配额事务导出/业务请求hash、imageModelPresets仍要求管理员明文key。保持全部原用例后修正，完整第二轮account106、submission69、presets86均通过。先前三文件定向失败261条222过/39失败（`j5ya6g`）及260过/1失败（`1oaZTf`）仍保留；最后read-count断言准确改为提交前/失败后各一次安全回读而非放宽错误，原P2002仍抛出、create仅一次。
- 画廊旧fixture升级后定向（`MveivV`）：原77/77通过，exit0/0skip/unhandled/pending；mock补lt/lte及Date值比较，断言按createdAt/id新游标、limit+1/末页null、AND过滤交集与新错误文案。旧UUID游标仍以本人可见anchor兼容；lifecycle=active与kept取交集为空，不放宽权限；不把定向77与第二轮1211相加伪造完整绿灯。
- 另三平台失败定向（`tN1gdm`）：37条34过/3失败，均Windows创建文件symlink的EPERM（backendStorageBoundaries:75、videoStorageSecurity:169、releaseMetadata:76），未到安全断言，未越权/未skip。需Linux兼容依赖环境补证，否则作为平台门禁未通过。

#### 6.5.1 SQLite foundation 与 PostgreSQL/Redis 分项结果

| 门禁 | 本轮实际结果 | 退出码与证明范围 |
|---|---|---|
| SQLite foundation (`NcO4b6`) | 6文件60/60、0skip/failedModules/pending/unhandled | exit0；临时SQLite/client仅测试根内；不是PG迁移/并发证据 |
| agent-runtime.cjs (`TTYQtJ`内首脚本) | 8/8 | 子进程exit0；真实PG/独立Redis，跨进程通知/取消/租约恢复；本轮不启用Redis停机 |
| agent-workflow.cjs (`TTYQtJ`内第二脚本) | 9/9，textCalls6/imageCalls2 | 子进程exit0；真实BullMQ Worker/PG/Redis+本机HTTP模型fixture，无付费供应商 |
| optimization-postgres.cjs首次 | 前四场景已执行，分页fixture漏imageUrl硬失败 | exit1；记录QA fixture缺陷，不计六场景完成 |
| optimization-postgres.cjs修正后 (`HZTMMw`) | 6/6 | exit0；真实最后1额度20竞争（1受理/19额度429）、首次建行/动作权限/原日双退款/共享lease与stale epoch/本人分页/视频受理后落库故障与新Node同键仅1次POST |

- 集成脚本显式设置隔离PG58668/Redis58137与运行时随机secret，原业务3001/5432/6379未接触；每次报告位于新临时输出子目录，不能复用旧文件。优化脚本仅补本次合成图片必填路径，未改生产。
- 配额20竞争输出实际P2034冲突重试日志，但最终断言仅1成功、19正常429，计数均1；这不是忽略数据库错误。视频故障只在测试进程临时注入受理ID落库失败，退出前恢复方法，新Node进程同键回读unknown不重发/不退款；不使用mock替代真实PG事务。
- `TTYQtJ`聚合runner最终exit1来自第三脚本首次fixture错误，不能把它称整组exit0；前两脚本各自exit0与第三修正后的独立exit0分开取证。
- 已编写真实PG优化集成：20并发争抢最后1额度及首次建行、动作权限事务复查、原创建日唯一退款、共享poll lease唯一持有/过期接管/stale epoch、本人跨类型分页隔离、视频本机HTTP受理后落库故障→新Node进程同键重试创建仍1、异参409、unknown不退款；脚本使用生产导出与真实PG，不以mock代替事务证据。
- 主理人独立提供的安全unit证据：主机backend/python17/17 exit0；Linux只读源码挂载、无网络现有python:3.12-slim容器security61/61与updater112/112 exit0。此前Windows symlink权限/UnixStreamServer/POSIX权限差异失败保留为平台不兼容，不改生产代码迎合、不算通过。这些不是完整Semgrep扫描或Docker updater备份恢复演练。
- 主理人固定扫描器自检已通过（semgrep1.182.1、固定规则commit/SHA、漏洞fixture3条/干净0/语法错误阻断）；其快照早于Agent最终改动，不能当最终源码审计。本轮主理人完整源码扫描97项发现、40项未审查阻断，已转独立安全复核，**目前不能发布**；本QA不修改扫描baseline、规则或生产实现来迎合绿灯。
- 真实供应商能力/付费模型、正式库迁移、部署、历史用户/媒体删除、密钥轮换、生产负载均未执行。完整Semgrep由主理人取证而非本QA执行，Docker updater恢复演练本QA未运行，不能用unit与CI合同替代。

### 6.6 最后冻结补丁的独立增量验收与本轮收尾

以下只验收完整第二轮之后的限定变更，不重写`oaKphz`失败快照，不把增量用例与完整计数相加。

| 最终增量门禁 | 真实结果 | 退出码与边界 |
|---|---|---|
| 学习参考图授权合同 | `studyReferenceAccess.test.ts` **71/71** | 与下两项同次运行`mJvtBL` exit0；真实Express HTTP+生产helper/原访问令牌规则+临时静态文件，repository为fixture；不导入读取dotenv的完整app |
| 个人图片既有访问负例 | `personalImageAccess.test.ts` **5/5** | 同次3文件总计**85/85**、failedModules/pending/unhandled/skip均0、stderr空 |
| Agent图片父版本独立专项 | `fullOptimizationGenerationEvents.test.ts` **9/9** | 同次`mJvtBL`；同态、过时、错误归属、心跳CAS等fixture不替代真实锁证明 |
| 最终后端类型与构建 | `tsc --project backend/tsconfig.json --noEmit`后`npm --prefix backend run build` | 同一依赖链`k69lw3` exit0、stderr空；正常tsc不清dist，包含最后学习引用helper与父版本接线 |
| 真实PG父版本补验 | `agent-parent-revision.cjs` **3/3** | `lgFzlV` exit0、stderr空；仅独立PG58668/full与Redis58137，运行时随机secret，无供应商 |
| 最终runner聚合安全边界 | `safeRunner.test.cjs` **10/10** | `ch1kIG` exit0、0失败/跳过；补中间批次失败/零测试/丢摘要不能被后续成功覆盖、实际模块数必须等于发现文件数、strict noSkip透传 |

- 学习引用71条覆盖：原始路径严格canonical小写UUID.webp、编码/重复斜杠/危险路径拒绝、攻击者公开记录中原/编码victim URL及prompt/source污染不作为授权依据、按目标ID与非discarded精确取记录、`study.referenceUrl`精确相等、正确token/错误token/重复token、团队public与个人模式兼容。独立测试使用真实helper与访问规则但mock repository，不冒称真实业务数据库授权端到端。
- `agent-parent-revision.cjs` 使用新编译的生产`message-state.synchronizeAgentGeneration`与`publishGenerationState`及真实PG锁：20并发同态completed同步仅使父revision从10→11一次，正文与UTF-16 textOffset不变；迟到running通知读取真实completed，不回退/不再增版；跨用户污染关联返回null且父/子不变。测试只创建本轮合成记录，不删除用户历史数据。
- 补充集成命令为显式`AGENT_VERIFY_ISOLATED=true`、测试前缀PG地址与独立Redis，先用`verificationEnvironment()`生成干净测试环境，再`spawnSync(node,[backend/tests/integration/agent-parent-revision.cjs])`并传播真实exit；与既有runtime8、workflow9、video/额度6分项，未重复这些已过脚本。
- 该PG父版本补验为最终新增脚本，不计入之前3脚本或完整Vitest分母。fixture与产物保留说明、真实供应商未测、生产部署未执行均不变。

**本轮最终QA判定：`IS_PASS:false`，不得发布。** 已完成授权范围内独立执行与修复取证；失败理由是后端完整第二轮实际exit1（画廊24条后续定向已修，但未再跑整套最终绿）与3条Windows文件symlink EPERM未进入安全断言/未通过，源安全扫描随后由主理人完成冻结快照全量验证（见 6.7），该静态门禁通过仍不替代运行平台测试。不存在用skip、忽略unhandled、伪造summary或降低安全baseline换绿灯。本轮不继续测试循环，任务5保留in_progress表示发布门禁未通过；执行交接在此收尾。

### 6.7 主理人最终冻结源码静态安全门禁补录

- 独立复核发现的学习参考图 `jobPayload contains URL` 授权混淆按实际缺陷修复，已取得本节 6.6 的 71 条 HTTP/helper 与既有访问负例独立证据，不能把该缺陷描述成原告警误报。
- `security/reviewed-findings.json` 最终为 91 个唯一精确 rule/path/start/end 条目，逐项重新核验源代码与真实 supporting guards，保持固定引擎/规则、全文件 SHA 和无通配策略。清单 LF SHA-256：`0da5c4e2f747185d2cd1302a8f73bc880aa08255760a3086780f033216e78825`；源/guard 指纹全部一致，未改扫描器规则。
- 主理人前一次最终快照误抓清单编辑中途状态，扫描 638 文件完成但 JSON 无效，退出码 1，不记成功。此后所有工程与审查文件冻结，重新复制无真实 `.env` 的 Git 可见源码，复制前后校验清单字节一致、逐项源/guard SHA 一致。
- 真实命令核心：现有 `semgrep/semgrep:1.182.1` 镜像，以源码只读挂载、独立报告目录写入，运行原 `python security/run_semgrep.py`；引擎版本、固定规则 commit / 归档 SHA、必扫源/测试/vendor 覆盖及精确审查规则均启用。不是仅执行 unit 自检。
- 最终完整扫描 `dYp5d2` **退出码 0、stderr 空**：`scanned_files=638`、`findings=97`、`reviewed_findings=97`、`unreviewed_findings=0`、`blocked=false`、`success=true`。97 是审计命中，不是零告警；91 个精确条目可对应重复规则命中，全部由原门禁算法复核，未忽略新 finding。
- 报告保留：`.verify-full-20261029/security-locked-j4medv5u/reports/scan/{status.json,review.json,semgrep.json,semgrep.sarif,scan.log}`。工作区关键源码与冻结快照 SHA 一致；验证产物已加入 Git / Docker 忽略，不进入交付源码或镜像，未清理用户授权保留的产物。
- **最终静态安全门禁通过不改变本轮总发布判定 `IS_PASS:false`**：后端最后完整快照 exit1、3 条 Windows symlink 平台用例未通过，后续增量不能冒充整套最终全绿；正式业务库未迁移、未部署、真实付费供应商未调用。
