# 大肥鱼宿主适配

来源：用户提供的 本地大肥鱼 项目。参考构建 dist/dafeiyu.js 的 SHA-256 为 22bd368f1b6ab5c2a79d2edb3dd416313da93ccc8bbb8ffdea646b14b31d6547。采用同目录 src/widget.ts、pet.ts、stream.ts、icons.ts、embed.ts 和 widget.css，通过 Vite 懒加载。

宿主适配：为请求增加可注入 transport 和 configEndpoint；锁定站内代理地址；按用户隔离存储；保留移动底栏安全距离；降低层级至业务弹窗以下；增加本地互动与隐藏；页面选区排除表单/私密区域；当前模块生图时展示思考与结果更新反馈。

动画、字体和声明从 dist/pet、dist/fonts、dist/licenses 原样复制至 frontend/public/dafeiyu/。原说明见 UPSTREAM_README.md。动画声明为个人非商业用途，商业发布需使用已获许可的素材或替换角色资源。

2026-10-25 附件适配：增加共享上传队列、粘贴/拖放、私有图片预览和附件下载；历史只保存附件元数据，聊天请求仅发送账号拥有的附件 ID。认证 transport 的同源白名单扩展到 /api/chat-attachments 及其私有预览/下载端点。

功能引导：服务端 `backend/src/services/companionPrompt.ts` 保存大肥鱼的角色规则与平台使用说明，`companionChat.ts` 在每次聊天的唯一 system 消息中携带。保留管理员推荐语言模型、用户主动附上的页面参考、私有附件和取消回复逻辑。覆盖 AI 助手、商品出图、蒙版改图、视频、画廊、压缩、提示词库、账户和管理员模块；团队 Skill 不会自动覆盖此提示词。完整使用文案位于部署目录 `DAFEIYU_FEATURE_GUIDE.md`，源精简文案为 `DAFEIYU_SYSTEM_PROMPT.txt`。

外观说明同步：宿主仅保留白板与星空夜间两种明暗样式，移除其他配色；服务端大肥鱼提示词和部署目录功能指南已同步说明。星空为静态背景，不改变生成与聊天行为。

桌宠化与多形象扩展：升级为真网页桌宠形态（悬停快捷工具栏、单击点触与四连戳彩蛋、双击展开聊天、页面自主散步巡游、拖拽惯性摆动与落底回弹、克劳德倒挂吸顶）。新增 `characters.ts` 与 `public/dafeiyu/characters/<id>/` 24fps VP9 透明通道连续动画视频集（`idle.webm`、`wave.webm`、`happy.webm`、`eat.webm`、`sleep.webm`、`special.webm`、`drag.webm`、`thinking.webm` 及首帧对齐 `poster.webp`），内置全员 12 位角色（DeepSeek 大肥鱼、GPT 姐姐、Grok 酱、克劳德酱、双子星姬、千问酱、月下 Kimi、清言小狐、3D 豆包、赛文奥特曼、抽象奶娃、比格多栋），全员统一采用与大肥鱼同源的连续视频播放管线与首尾无缝归位过渡，并在 `companionPrompt.ts` 服务端白名单联动切换说话语气。
