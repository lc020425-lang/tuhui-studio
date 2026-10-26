# UI 重构接续记录（2026-10-25）

本轮在 `artifacts/draw-cqyxcy-migration-20261024` 内继续 Claude 中断的界面重构。页面沿用已建立的紧凑创作工作台、共享工具栏、结果画布和语义色彩规范。

## 完成内容

- 补入中断前未写入的画廊、图组、图片详情与压缩面板样式，保留图片选择、收藏、分组、下载和浏览器内压缩行为。
- 将原先只有注释的 admin.css 补齐，覆盖运维、账户、日志、供应商、团队 Skill、提示词库和站点设置；后台日期控件使用项目主题适配器。
- 将登录页、平台管理、公告、反馈和共享历史弹窗接入当前组件规范。
- 修复商品创作在手机端被 flex/grid 压缩高度后，表单、提交栏与结果区相互覆盖的问题。
- 修复响应式布局变量被后置默认值覆盖、手机参数输入字号不足、后台日期标签换行与当前导航不可见的问题。
- 修复减少动态效果时，非零全局 transition-duration 干扰 antd 弹层定位的问题。日期范围的两个月份在手机端垂直排列并可以滚动。
- 保留 palette.ts 的五套主题定义，通过语义令牌提高浅色辅助文字和头像字母的对比。
- 修正旧 image-chat 退役测试中的两处正则语法错误，并扩展已有移动布局回归脚本。

## 样式维护

全局入口仍是 frontend/src/styles/globals.css。基础令牌在 Tailwind base 层，shell.css 的断点可覆盖布局变量。组件使用 components.css；外壳、工作台、页面、后台、第三方弹层分别使用 shell.css、workspace.css、pages.css、admin.css、popup-surfaces.css。

首屏主题和运行时继续共用 frontend/src/theme/palette.ts。antd 适配位于 frontend/src/theme/antTheme.ts。原 studio.css、migrated-features.css、admin-workspace.css 不在当前入口中加载。

## 本地预览

在该整合版根目录执行：

~~~powershell
node scripts/preview-dev.cjs
~~~

打开终端输出的 http://127.0.0.1:5180/workspace?preview=1。预览使用只读演示数据，支持 Vite 热更新；生成与配置写入返回演示模式提示，不连接真实模型、数据库或计费服务。后台可直接访问同一端口的 /admin/dashboard。

脚本显式使用 frontend 工作目录，使 Tailwind 的内容扫描与 npm run dev 一致。.claude/launch.json 已改用这个项目内入口，不再依赖 Claude 临时目录。

## 验证结果

| 检查 | 结果 |
| --- | --- |
| npm test（完整前端） | 42 个测试文件、349 项全部通过 |
| npm run build | TypeScript 与 Vite 生产构建通过 |
| frontend/tests/mobile-layout.cjs frontend/dist | 320px、390px 通过；8 个可见表单控件字号均至少 16px |
| 商品创作移动布局 | 表单内容高度与滚动高度一致；结果区始于表单之后 |
| 减少动态效果下日期弹层 | 弹层处于视口内，两个日历均保留 |
| 主要页面浏览器检查 | 8 个页面/视图 × 4 个尺寸与明暗组合，共 32 组通过 |
| 后台浏览器检查 | 7 个页签 × 桌面/窄屏，共 14 组通过 |
| 主题检查 | 5 套 × 明暗，共 10 组；主按钮最低对比 4.70:1，抽样辅助文字最低 5.15:1 |
| 交互检查 | 画廊密度、缩放/复位/Escape、图组编辑入口、图片压缩、公告/反馈/历史弹层、登录入口和密码显示通过 |

主页面组合为 1440px 浅色、768px 浅色、390px 深色、320px 深色；后台组合为 1440px 浅色和 320px 深色。截图使用演示图片和记录，不代表真实业务数据。

证据在 docs/verification/ui-refactor-20261025/：vitest-results.json、mobile-production.json、browser-layout-final.json、admin-layout-final.json、theme-checks.json、interactions.json，以及 page-*、admin-*、theme-* 截图。总览为 ui-refactor-overview.png。

## 范围与恢复

原重构前备份位于 .aiproject/ui-refactor-20261025/before/，接手快照位于同目录 codex-start/。接手后的文件清单在验证目录 changed-files.json。

本轮完成源码、前端生产产物与本地界面预览。未执行真实付费生成、生产接口写入、服务器发布或 3001 Docker 镜像更新；现有发布包的 SHA256SUMS 仍对应其原发布版本，需要下次打包时重新生成。
