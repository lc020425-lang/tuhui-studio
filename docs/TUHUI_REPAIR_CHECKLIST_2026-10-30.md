# 图绘 TUHUI 修复工作清单（2026-10-30）

更新于 2026-10-30，Asia/Shanghai。本清单记录本轮实际修改、部署与验证，前轮验收手册保留为历史记录。本轮工作区有未提交修改，未创建提交、标签或远程发布。

## 已修复并部署

| 状态 | 项目 | 最终行为与证据 |
| --- | --- | --- |
| 已完成 | 原生联网接入 | 默认 Grok grok-4.7 通过 Responses web_search 真实请求；应用 SSE 流完成并持久化 7 条 provider_search 来源。gpt-6.1-sol 也已通过原生联网探测。没有配置外部 Tavily/Brave/SearXNG，不影响已验证通道的原生搜索。 |
| 已完成 | 后台原生联网验证入口 | 每个支持的语言模型有“验证原生联网”按钮；未保存配置时不可验证。验证会真实请求供应商并提示可能收费；只有已完成的 web_search 工具调用及非空答案才能保存 verified，普通文本链接不算证据。管理员鉴权、频率限制及 updatedAt 乐观并发检查生效。 |
| 已完成 | 联网引用空链接 | 修复 [[1]](URL) 在流式清洗时被转成 [[1]]()；按 1、2、7 字符等分块回归通过，部署后真实新对话没有空链接。 |
| 已完成 | 视频请求档位 | 768×768 的 Grok 请求使用 720p 档位。真实新任务输出 H.264、720×720、约 3.041667 秒，下载 HTTP 200。供应商仍按档位输出，不承诺精确生成 768×768。 |
| 已完成 | 视频结果信息 | 播放器 loadedmetadata 读取实际宽高与时长；界面分别显示请求和实际值，尺寸不一致时明确提示。切换任务不沿用另一视频的测量值，保留供应商原文件。 |
| 已完成 | 构建与运行版本追踪 | Docker/Compose 显式传递元数据；增加 scripts/build-local-image.cjs，一次构建共用镜像、计算实际构建输入 SHA-256，工作区修改显示完整SHA-dirty.摘要。构建期间输入变化会拒绝部署，修改版本不能冒充正式发布。健康接口返回构建时间和类型。 |
| 已完成 | 版本目录重试与状态 | 修复失败结果实际缓存20分钟而后台策略为1分钟的不一致；失败1分钟后可重新取目录。过期缓存显示刷新中，外部检查失败不冒充“已是最新”，保留上次结果，危险更新操作继续禁用。 |
| 已完成 | 媒体清理越界 | 复现了父目录软链接可绕过词法路径包含检查的问题；图片/视频删除核对真实父目录，以解析后的安全路径删除，拒绝外部目标。保持末端软链接只删除链接自身和缺文件重复清理的幂等行为。Windows junction 与 Linux symlink 回归通过。 |
| 已完成 | 轮询取消与超时 | 修复取消等待中的计时器后 Promise 永不落定、fetch挂起时超时失效和同key批次互相覆盖；取消/卸载/超时都能落定，网络暂时失败仍按间隔继续查询。 |
| 已完成 | API缓存竞态 | 切换key立即启用新请求，旧响应不能覆盖新key；卸载/重取通过版本序号丢弃旧结果，使用当前fetcher，失败时按配置保留已有缓存。 |
| 已完成 | 引用同步、性能与无效代码 | 将账号、当前输入、桌宠活动及关闭回调的ref同步移到提交后的layout effect；清理多处无效导入与后台统计any断言；性能监控改用React Profiler测实际渲染耗时，日志采用固定格式。未通过关闭规则掩盖警告。 |
| 已完成 | 前后端依赖漏洞 | 在现有兼容版本范围内更新锁文件：后端body-parser、undici、qs、ip-address等；前端follow-redirects、Vite、Vitest、source-map-js、selector-parser等。前后端完整 npm audit 均为0 vulnerabilities，新镜像包含修复版本。 |
| 已完成 | 安全扫描执行与审查 | 固定Semgrep 1.182.1、固定规则提交/归档摘要；排除本机验收缓存，不排除生产、测试或vendor源码；修复测试语法的扫描器兼容性、保留超时部分日志。每条审查绑定规则、路径、精确位置、整文件和支撑文件摘要。 |
| 已完成 | Gitleaks历史与工作区 | 扫描49个历史提交及当前源码快照。两项历史命中已核实为固定测试值，按generic-api-key规则增加精确路径＋精确值的AND例外；未豁免整个目录、提交或规则。最终两次扫描均无泄漏。 |
| 已完成 | Windows验收可移植性 | 受系统文件软链接权限限制的3个用例明确计为skip，并由Linux实际覆盖；媒体父目录测试使用Windows junction而非跳过。保留了旧Node版本原生崩溃日志，较新的本机Node 24.22.1完整复跑通过。 |
| 已完成 | 本地部署及浏览器验收 | app/worker同一镜像，migrate退出0；数据库、Redis、app、worker均健康。桌面1440px与手机390px验证联网记录、验证按钮、视频尺寸和下载；无页面脚本错误及横向溢出，界面检测器无新增发现。 |

## 最终验证结果

| 检查 | 本轮结果 |
| --- | --- |
| 前端完整回归 | 63个文件，596 passed，0 failed，0 skipped，0 unhandled |
| 后端Linux完整回归 | 94个模块，1440项，1428 passed，12 skipped，0 failed，0 unhandled，exit 0 |
| 后端Windows完整回归（Node 24.22.1） | 94个模块，1440项，1430 passed，10 skipped，0 failed，0 unhandled，exit 0 |
| 跳过项归属 | 基础集成7项在单独foundation执行；Linux额外跳过Windows专用脚本5项；Windows额外跳过文件软链接权限相关3项。未把skip计为pass。 |
| 独立foundation | 60 passed，0 skipped，exit 0；临时SQLite仅为基础行为夹具，不代表PostgreSQL迁移或负载验证 |
| 安全执行边界测试（Linux） | 62项全部通过 |
| updater单元及边界测试（Linux） | 112项全部通过；本轮未将其称为真实宿主切换/回退演练 |
| 安全runner与媒体保留测试 | 11项全部通过 |
| npm audit | 前端0、后端0漏洞，均使用本轮锁文件 |
| Semgrep | 当前源码661个扫描文件，96条匹配均经精确审查，unreviewed 0，scan errors 0，blocked false |
| Gitleaks | 完整历史49个提交及当前工作区快照均无未豁免泄漏 |
| 构建 | 前后端TypeScript、Vite/Docker构建和Compose配置检查通过 |
| UI | 浏览器1440px/390px检查通过，检测器结果[]，无pageerror或横向溢出 |
| lint | 0 errors；仍有存量warning：后端279、前端82，详见下方边界，不宣称清零 |

运行身份：

- VERSION：1.1.0
- 构建时间：2026-10-30T09:08:48.965Z
- 修订标识：a85ce54ac7a39e1210d0f76ea73bf75b10da27aa-dirty.de61d6421242
- 构建输入完整摘要：de61d6421242f71f7ba59a2f7e6f116be86f03db158d4b5f066a5a7ecdfe5988
- app/worker镜像：sha256:85bd8d87a35fb499679df39e8d3815b19ae8ad27fdcfad4ca664a73c9aa9c778
- 健康接口修订标识与当前构建输入一致；数据库、Redis、worker均ok，workers=1。

## 仍受外部条件限制或保留的技术债

- [ ] gpt-6原生联网：两次显式探测均收到上游HTTP503；普通对话链路与此独立。保持unverified，不能据此声称供应商永久不支持。默认Grok和gpt-6.1-sol已可用，不会静默把gpt-6的失败改为另一个模型的成功。
- [ ] GitHub发布目录：本次真实请求返回403权限不足/额度耗尽；仍需有效读取权限或额度恢复。未关闭鉴权、绕过更新门禁或伪造“最新版本”。
- [ ] 存量lint警告尚未清零。后端主要为测试夹具any，前端包括React Compiler建议、已有effect初始化与依赖、旧页面类型。此次修复有复现的轮询/缓存竞态、渲染期间ref写入、性能计时及无效导入；没有为了零警告屏蔽规则、把any换成伪装类型或修改测试门槛。
- [ ] 正式发布前仍应独立执行真实宿主updater切换/回退、多实例和负载验收。本轮112项updater测试、健康检查和基础集成不能代替这些演练。

旧失败图片/视频任务和历史对话继续保留。用户提供的API Key只保留在服务端密文配置，不写入本清单、源码或交付证据。新生成的验收视频及会话作为本轮证据保留，没有执行删除媒体、重置数据库或清理历史操作。

## 证据位置

- 面向用户的报告、截图、原生搜索结果JSON和720p视频：C:/Users/33008/Documents/Codex/2026-10-29/http-127-0-0-1-3001/outputs/full-fixes-20261030/
- 工程日志（Git忽略）：security-reports/verification/，包含完整运行、审计、运行身份与界面检查结果；失败历史日志也保留。
- Semgrep：security-reports/scan-final/；Gitleaks：security-reports/gitleaks/；精确审查清单：security/reviewed-findings.json。
- 本轮源码快照清单及隔离测试归档：工作目录work/security-current-20261030/。运行数据备份继续保留在原私有work目录，未复制到outputs。


## 追加：gpt-6.1-sol原生联网独立复验（2026-10-30 17:44）

本节为后续变更；前面的全量计数与运行身份属于17:30前的修复批次。

- 使用已配置的gpt-6.1-sol，openai-responses协议，显式webSearch=required，测试W3C官方资料；没有切换其他模型。
- 首次实测原生搜索成功，同时复现了原生搜索完成后又执行应用联网标记导致无配置外部搜索警告的问题。
- 已修复：原生来源证据存在时不重复执行外部搜索；关闭联网时也不执行文本标记。流式和最终正文一致移除有效WEB_SEARCH标记，保留无效标记作诊断。
- 部署后复验：HTTP 200，状态completed，12.22秒，18条provider_search来源，error事件0，工具标记残留0。
- 相关149项回归通过；Linux后端94模块完整回归1474 passed / 12 skipped / 0 failed / 0 unhandled，exit 0。最新Windows全量运行仍遇到Node原生进程崩溃，保留日志，不与Linux结果合并。
- 当前源码Semgrep：661个扫描文件，96条匹配均经精确审查，无新增未审查项。
- 当前修订标识：a85ce54ac7a39e1210d0f76ea73bf75b10da27aa-dirty.23f902126297；构建时间：2026-10-30T09:40:12.407Z；健康状态ok。
- 真实复验对话标题：gpt-6.1-sol 原生联网复验 2026-10-30。会话保留在网页对话列表。
- 结果JSON：outputs/full-fixes-20261030/gpt-6.1-sol-native-search-final.json；工程日志security-reports/verification/gpt-native-*。
