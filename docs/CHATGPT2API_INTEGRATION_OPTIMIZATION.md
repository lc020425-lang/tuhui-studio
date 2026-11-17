# AI-Draw 参考 ChatGPT2API 优化清单与改造前后优缺点对比

本文档完整梳理 `ai-drawing-platform`（`e:\tuhui`）参考 `chatgpt2api`（v3.2.9）完成的**优化事项清单**、**前后端框架改造对比**以及**各项优化前后的优缺点（Trade-offs）分析**。

---

## 一、完整优化清单（共 7 大模块、16 项具体改造）

| 序号 | 所属模块 | 优化项名称 | 对标 `chatgpt2api` 模块 | 落地文件（`e:\tuhui`） | 状态 |
| :---: | :--- | :--- | :--- | :--- | :---: |
| **01** | **后台实时监控** | 独立「实时监控」页签 + 自动轮询控制栏（1–300s 间隔持久化、暂停/恢复） | `Monitor-CqljckPV.js` | [AdminDashboard.tsx](file:///e:/tuhui/frontend/src/pages/AdminDashboard.tsx)、[RealtimeMonitorPanel.tsx](file:///e:/tuhui/frontend/src/components/admin/RealtimeMonitorPanel.tsx) | 已完成 |
| **02** | **后台实时监控** | 2×2 四大诊断指标卡（32 个实时指标格：实时概览/入口与出口/渠道与重试/生成与交付） | `services/monitor_view.py` | [monitor.view.ts](file:///e:/tuhui/backend/src/modules/monitor/monitor.view.ts)、[monitor.service.ts](file:///e:/tuhui/backend/src/modules/monitor/monitor.service.ts) | 已完成 |
| **03** | **后台实时监控** | 三段式监控明细面板（`活跃请求` / `最近完成` / `慢请求` 双列瓶颈卡片） | `Monitor-CqljckPV.js` + `Monitor-D_azQj1Z.css` | [RealtimeMonitorPanel.tsx](file:///e:/tuhui/frontend/src/components/admin/RealtimeMonitorPanel.tsx)、[admin.ts](file:///e:/tuhui/backend/src/routes/admin.ts) | 已完成 |
| **04** | **日志与诊断抽屉** | 右侧滑出式「请求详情抽屉」（相对耗时进度条、发光圆点阶段时间线、错误隔离） | `RequestDetailDrawer` + `request_detail_view.py` | [RequestDetailDrawer.tsx](file:///e:/tuhui/frontend/src/components/admin/RequestDetailDrawer.tsx) | 已完成 |
| **05** | **日志与诊断抽屉** | 生成日志页顶部 6 格统计条 + 状态/类型筛选胶囊 + 实时关键词过滤 | `Logs-liFXCKue.js` | [LogsTab.tsx](file:///e:/tuhui/frontend/src/components/admin/LogsTab.tsx) | 已完成 |
| **06** | **故障分类体系** | 17 类标准生图故障策略表 + API Key 脱敏 + 用户安全提示与管理员原始错误分离 | `services/image_failure.py` | [imageFailurePolicy.ts](file:///e:/tuhui/backend/src/services/imageFailurePolicy.ts)、[generationRunner.ts](file:///e:/tuhui/backend/src/services/generationRunner.ts) | 已完成 |
| **07** | **生图协议兼容** | 修复多候选响应只取首项（`.slice(0, 1)`）Bug + 兼容 Responses `image_generation_call` | `services/protocol/openai_v1_response.py` | [customOpenAICompatible.ts](file:///e:/tuhui/backend/src/services/aiProviders/customOpenAICompatible.ts) | 已完成 |
| **08** | **多参考图透传** | 全链路支持 `sourceImages?: string[]` 多张独立参考图，仅单图旧渠道自动降级拼板 | `api/image_inputs.py` + `openai_v1_image_edit.py` | [generate.ts](file:///e:/tuhui/backend/src/routes/generate.ts)、[generationRunner.ts](file:///e:/tuhui/backend/src/services/generationRunner.ts)、[gemini.ts](file:///e:/tuhui/backend/src/services/aiProviders/gemini.ts) | 已完成 |
| **09** | **图像后处理管线** | EXIF 自动纠偏 + RGBA 白底铺平转 JPEG/WebP + Lanczos3 智能超分 + 遮罩尺寸自动对齐 | `conversation.py` + `image_upscale_service.py` | [imagePostProcessor.ts](file:///e:/tuhui/backend/src/services/imagePostProcessor.ts)、[imageStorage.ts](file:///e:/tuhui/backend/src/services/imageStorage.ts) | 已完成 |
| **10** | **提示词库升级** | 内置离线精选种子库 + HTML 脏标签清洗 + 失败冷却从 1 小时缩短为 60 秒 + 联动回填参数 | `prompt_library_service.py` + `default_prompt_library.json` | [builtinPromptCatalog.ts](file:///e:/tuhui/backend/src/services/builtinPromptCatalog.ts)、[promptLibrary.ts](file:///e:/tuhui/backend/src/services/promptLibrary.ts)、[PromptLibraryDialog.tsx](file:///e:/tuhui/frontend/src/components/workspace/PromptLibraryDialog.tsx) | 已完成 |
| **11** | **局部重绘工具箱** | 遮罩编辑器新增矩形框选（`rect`）、边缘高斯羽化（0–24px）、一键反选、选区显隐切换 | `StudioInpaintModal` | [ImageMaskEditor.tsx](file:///e:/tuhui/frontend/src/components/mask/ImageMaskEditor.tsx)、[MaskEditPage.tsx](file:///e:/tuhui/frontend/src/pages/MaskEditPage.tsx) | 已完成 |
| **12** | **图片对比与下载** | 新增「滑杆对比 + 并排对比」双模式弹窗 + 工作台多选自动打包单次 ZIP 下载 | `StudioImageCompareModal` + `download_images_zip` | [ImageCompareModal.tsx](file:///e:/tuhui/frontend/src/components/common/ImageCompareModal.tsx)、[ResultCard.tsx](file:///e:/tuhui/frontend/src/components/workspace/ResultCard.tsx)、[useWorkspaceBatchActions.ts](file:///e:/tuhui/frontend/src/hooks/useWorkspaceBatchActions.ts) | 已完成 |
| **13** | **画廊清理安全** | 运维定期清理脚本新增 `isRetainedGalleryAsset` 白名单，严格保护 `kept` 与作品集图片 | `services/image_service.py` | [maintenance/image-retention.cjs](file:///e:/tuhui/maintenance/image-retention.cjs) | 已完成 |
| **14** | **后端分层框架** | 建立 `modules/{catalog,monitor,admin}` 的 `Service + View Presenter` 分层，瘦身巨石路由 | `model_catalog_service.py` + `*_view.py` | [catalog.service.ts](file:///e:/tuhui/backend/src/modules/catalog/catalog.service.ts)、[logs.service.ts](file:///e:/tuhui/backend/src/modules/admin/logs.service.ts)、[storage.service.ts](file:///e:/tuhui/backend/src/modules/admin/storage.service.ts) | 已完成 |
| **15** | **前端运行时框架** | 抽离 `features/studio` 可复用运行时 Hooks 与模块化 API/Store 切片 | `useModelCatalog` + `usePageRuntime` | [useModelCatalogRuntime.ts](file:///e:/tuhui/frontend/src/features/studio/useModelCatalogRuntime.ts)、[useGenerationPollerRuntime.ts](file:///e:/tuhui/frontend/src/features/studio/useGenerationPollerRuntime.ts)、[useReferenceImageRuntime.ts](file:///e:/tuhui/frontend/src/features/studio/useReferenceImageRuntime.ts) | 已完成 |
| **16** | **测试工程修复** | 修复 Windows 盘符大小写导致 Vitest runner 报错 + 新增前后端专项回归测试套件 | `tests/` | [run-safe-tests.cjs](file:///e:/tuhui/backend/tests/run-safe-tests.cjs)、[chatgpt2apiIntegrationOptimizations.test.ts](file:///e:/tuhui/backend/tests/chatgpt2apiIntegrationOptimizations.test.ts)、[imageCompareAndMaskTools.test.tsx](file:///e:/tuhui/frontend/tests/imageCompareAndMaskTools.test.tsx) | 已完成 |

---

## 二、优化前后全方位对比与优缺点（Trade-offs）分析

### 1. 后台监控与日志诊断体系
| 维度 | 优化前（原 `ai-draw` 1.1.1） | 优化后（对标 `chatgpt2api` 3.2.9） |
| :--- | :--- | :--- |
| **功能表现** | 仅有简单的区间计数卡片与静态分页日志表；无活跃请求视图，无分阶段 P50/P95 统计，无慢请求瓶颈卡片，点击日志无法查看时间线。 | 独立「实时监控」页 + 32 格 4 大诊断分组卡片 + `活跃请求 / 最近完成 / 慢请求` 三视图 + 右侧滑出式 `RequestDetailDrawer`（含相对耗时条形图与发光圆点阶段时间线）。 |
| **改造前优缺点** | **优点**：实现极简，无内存常驻状态。<br>**缺点**：可观测性极差，遇到生图慢或偶发报错时无法判断卡在队列、上游推理还是图片下载。 | **优点**：视觉层次清晰舒适，一眼定位并发水位、P95 瓶颈阶段、慢请求原因与单次调用全生命周期时间线；内存环形缓冲区实现**零额外数据库写压力**。<br>**缺点（边界）**：实时窗口保存在进程内存中（上限 120 条完成记录），多副本水平扩容时单进程内存只反映本实例实时态（为此我们补充了冷启动自动从数据库回填近期记录的机制）。 |

### 2. 错误分类与安全隔离机制
| 维度 | 优化前（原 `ai-draw` 1.1.1） | 优化后（`imageFailurePolicy.ts`） |
| :--- | :--- | :--- |
| **功能表现** | 各 Provider 直接抛出英文异常或原始 HTTP 响应体；前端直接显示粗糙错误，管理端也缺乏标准化故障分类。 | 内置 17 类标准故障码（`content_policy_violation`、`upstream_rate_limit`、`upstream_quota_exceeded` 等），自动脱敏 `sk-...`/`Bearer` 密钥，分离对外 `public_error` 与管理员 `raw_error`。 |
| **改造前优缺点** | **优点**：无映射层开销，原样透传。<br>**缺点**：普通用户看到 JSON/英文报错体验差，且存在把上游内部 URL 或 Token 片段泄露给普通用户的风险；队列难以精确判断是否可重试。 | **优点**：普通用户看到清晰可操作的中文提示，管理员在详情抽屉看到脱敏后的完整原始错误与故障码，队列重试边界确定。<br>**缺点（边界）**：新增未知上游自定义错误文案会归入默认兜底策略 `upstream_internal_error`，需随新渠道接入按需扩充正则规则表。 |

### 3. 多参考图输入与生图协议兼容
| 维度 | 优化前（原 `ai-draw` 1.1.1） | 优化后（`sourceImages` + 全候选解析） |
| :--- | :--- | :--- |
| **功能表现** | 前端上传多张参考图时，强制在浏览器用 `#f4f1eb` 画布拼成单张网格 JPEG；后端 `customOpenAICompatible.ts` 只检查 `candidates.slice(0, 1)`。 | 前后端全链路支持 `sourceImages?: string[]`（最多 16 张）；多图渠道（`/v1/images/edits`、Chat、Gemini）直接发送独立多图，仅单图旧渠道由后端降级拼板；完整遍历所有候选事件与 `image_generation_call`。 |
| **改造前优缺点** | **优点**：所有渠道只需处理单张 `sourceImage`，载荷较小。<br>**缺点**：多图被压成一张小网格图后分辨率骤降、带灰白底边，模型极易把拼图边框也画进结果里；Responses 流式事件首项非图片时直接误判失败。 | **优点**：彻底发挥 `chatgpt2api`（`gpt-image-1`）与 Gemini 的原生多图融合能力，画质与主体一致性大幅提升；流式与多段响应不再漏图。<br>**缺点（边界）**：多张高清原图同时上传时单次请求 JSON/Multipart 体积增大（已增加单图 10MB、总计 30MB 守卫限制）。 |

### 4. 生图后处理与分辨率超分补齐（Upscale）
| 维度 | 优化前（原 `ai-draw` 1.1.1） | 优化后（`imagePostProcessor.ts`） |
| :--- | :--- | :--- |
| **功能表现** | 仅做超限缩小；若上游忽略 `output_format` 仍返回 PNG，不会转为用户要求的 JPEG/WebP；不支持小图超分放大。 | 基于 `sharp` 统一处理 EXIF 旋转、RGBA 透明白底铺平转 JPEG/WebP、可选 Lanczos3 超分放大及遮罩尺寸自动对齐。 |
| **改造前优缺点** | **优点**：直接落盘原始字节（`keepOriginal`），CPU 开销最低。<br>**缺点**：用户选了 JPEG/WebP 却拿到 PNG，或透明 PNG 转 JPEG 变黑底；部分逆向/中转渠道固定返回 1024px 时无法满足 2K/4K 交付尺寸。 | **优点**：输出格式严格符合用户选择，透明通道转 JPEG 干净白底无黑块，低分辨率上游图可高质量补齐尺寸。<br>**缺点（边界）**：当触发格式转换或 Lanczos3 超分时，Worker 会增加约 50–180ms 的本地 `sharp` 图像处理耗时（未触发时仍走零拷贝快速路径）。 |

### 5. 提示词库架构与回填体验
| 维度 | 优化前（原 `ai-draw` 1.1.1） | 优化后（`builtinPromptCatalog.ts` + `promptLibrary.ts`） |
| :--- | :--- | :--- |
| **功能表现** | 纯内存缓存、无内置种子；拉取失败也按 1 小时 TTL 缓存锁死；未清洗 HTML 标签；前端选用只回填纯文本。 | 内置精选中文种子库兜底；失败采用 **60 秒短冷却**快速重试；自动清洗 HTML 标签与实体；前端选用时联动回填推荐比例与生成张数。 |
| **改造前优缺点** | **优点**：代码简单。<br>**缺点**：服务器一旦连不上 GitHub Raw，1 小时内提示词库持续报错不可用；部分词源带 `<br>`/`<p>` 污染界面；选用模板后还要手动调整比例。 | **优点**：离线/内网环境开箱即用，偶发网络抖动 1 分钟自动恢复，界面文案干净，一键套用体验完整。<br>**缺点（边界）**：内置种子库需随版本发布更新。 |

### 6. 局部重绘（Inpaint）、图片对比与批量下载
| 维度 | 优化前（原 `ai-draw` 1.1.1） | 优化后（对标 `StudioInpaintModal` & `StudioImageCompareModal`） |
| :--- | :--- | :--- |
| **功能表现** | 局部修图仅有画笔和橡皮擦；对比只有卡片内静态并排小图；批量下载靠 `forEach` 连续触发多个 `<a download>`。 | 遮罩编辑器支持**画笔 + 矩形框选 + 0–24px 边缘高斯羽化 + 一键反选 + 选区显隐**；新增**滑杆对比/并排对比双模式弹窗**；批量下载自动通过 `fflate` 打包为单个 `.zip`。 |
| **改造前优缺点** | **优点**：无额外弹窗与打包开销。<br>**缺点**：规则物体难以快速涂抹，硬边遮罩重绘容易留接缝，无法拖动滑杆精细比对修图前后五官/文字细节，选多张图下载会被 Chrome 拦截。 | **优点**：局部修图效率与边缘自然度显著提升，滑杆对比直观清晰，多图 ZIP 打包一次下载永不被浏览器拦截。<br>**缺点（边界）**：前端 ZIP 打包在浏览器内存中完成（已设置单次最多 50 个文件、总计 200MB 的内存安全上限）。 |

### 7. 前后端工程框架（巨石文件 vs 分层模块化）
| 维度 | 优化前（原 `ai-draw` 1.1.1） | 优化后（v2 模块化分层架构） |
| :--- | :--- | :--- |
| **架构形态** | 后端 `routes/admin.ts`（1,652 行）、`routes/config.ts`（1,142 行）内联大量 SQL 与拼装逻辑；前端页面各自复制一套模型目录、轮询恢复与参考图逻辑。 | 后端建立 `Routes -> Domain Modules (Service + View Presenter) -> Core Pipelines -> Providers` 四层架构；前端建立 `Pages -> Features Runtime Hooks -> Scoped Stores -> Modular API` 四层架构。 |
| **改造前优缺点** | **优点**：单文件顺着往下写，初期快。<br>**缺点**：文件过千行后难以定位和复用，改一处容易改坏另一处，测试Mock成本高。 | **优点**：职责单一、视图投影（`*.view.ts`）纯函数化极易单测，前后端新增能力无需再往巨石路由和页面里堆砌代码，同时通过聚合导出保持了对既有调用与测试的 100% 向下兼容。<br>**缺点（边界）**：目录层级与文件数量有所增加（新增 24 个文件），开发者需遵循 `modules/` 与 `features/` 的分层约定。 |
