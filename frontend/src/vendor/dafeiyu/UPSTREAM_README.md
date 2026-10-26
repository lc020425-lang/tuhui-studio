# 大肥鱼 · 网页悬浮智能助手

参考 [MerZlin/dsh-pet-indesktop](https://github.com/MerZlin/dsh-pet-indesktop) 的桌宠体验，把「深深 / 大肥鱼」封装成可以嵌入网页的独立组件。此版本是重新实现的 Web 版本，不运行 Python、Qt 或桌面进程。

## 先运行

需要 Node.js 22.12+ 或 24+。

```bash
npm install
npm run dev
```

开发页在 http://127.0.0.1:5173，配套 API 在 http://127.0.0.1:8787。没有密钥时使用明确标注的本地体验回复，不会调用付费模型。

## 已有功能

- 原项目透明 WebM 角色动画：待机、挥手、开心、拖拽、思考、小憩、吃饭和召唤小鲸鱼。
- 页面内拖动、边界限制、方向键移动、位置与大小记忆；点击角色打开聊天。
- 流式回复、停止生成、失败重试、新对话、本地聊天记录。
- 用户主动附上页面正文或选中文字。不会自动抓取页面，也不读取表单、标注为 data-private 的区域或系统屏幕。
- 手机聊天面板、键盘操作、减少动态效果偏好，以及视频加载失败时的静态回退。
- Shadow DOM 样式隔离，可独立加载，不要求宿主网页安装 React/Vue。
- 服务端持有密钥，内置请求长度限制、来源白名单、超时和基础限流。

## 连接真实 AI

复制 .env.example 为 .env，然后填写：

```dotenv
AI_API_KEY=你的模型密钥
AI_BASE_URL=https://api.deepseek.com/v1
AI_MODEL=deepseek-v4-flash
```

重启 npm run dev。代码使用兼容 Chat Completions 的 POST /chat/completions 流式接口；也可换成提供相同协议的模型供应商。默认 DeepSeek 模型按照 2026-10-25 官方文档配置，并为官方地址关闭思考模式，以便快速回应。其他供应商不会收到 DeepSeek 的 thinking 参数。

**API 密钥只放在服务端 .env 中。** 不要把它写入 HTML、前端打包配置、组件属性或聊天设置。设置中的「聊天代理地址」指向你自己的后端。

本次没有配置真实密钥；模型代理的请求、流解析及异常路径使用模拟服务测试，真实模型调用需配置后验证。

## 构建与部署

```bash
npm run build
npm start
```

打开 http://127.0.0.1:8787。dist/ 同时包含完整体验页、dafeiyu.js、pet/ 动画、fonts/ 字体和 licenses/ 声明。不要只复制 JS 而遗漏动画和声明目录。

默认只监听 127.0.0.1，便于接入 HTTPS 反向代理。若需要直接对外监听，可在服务端设置 HOST=0.0.0.0。PORT 默认 8787。真实公开部署时，应在你自己的网关加入用户认证及费用/调用额度控制；内置 IP 限流和 CORS 不等同于用户身份认证。反向代理需关闭 /api/chat 的响应缓冲，保留 SSE 流。

## 嵌入现有网页

先部署项目，再在网页的 body 结束标签前加入（把 fish.example.com 换成你的域名）：

```html
<script
  src="https://fish.example.com/dafeiyu.js"
  data-endpoint="https://fish.example.com/api/chat"
  data-assets="https://fish.example.com/pet/"
  defer
></script>
```

在服务端 .env 中给宿主网页添加精确来源，多个用英文逗号分开：

```dotenv
ALLOWED_ORIGINS=https://www.example.com,https://blog.example.com
```

本地真实嵌入示例：运行开发服务并构建后访问 http://127.0.0.1:5173/embed-example.html。

同源部署可以省略 data-endpoint 和 data-assets，脚本默认使用自身所在目录下的 api/chat 与 pet/。体验页中的复制按钮会生成当前本机地址，正式上线时需要替换成部署地址。

若宿主设置了 CSP，请允许自己的助手域名用于 script-src、connect-src、media-src 与 img-src；组件样式通过 Shadow DOM 中的 style 注入，需要相应的样式策略。当前未提供 CSP nonce 配置。

### 手动挂载 / React / Vue

将脚本标记 data-auto="false"，在它加载完成后调用全局 Dafeiyu.mount。比如在 React 的 useEffect 或 Vue 的 onMounted 中挂载，卸载时调用 assistant.remove()。

```javascript
const assistant = Dafeiyu.mount({
  endpoint: '/api/chat',
  assetsBase: '/pet/',
  storageKey: 'my-site:fish',
  size: 'normal',
  motion: true,
});
assistant.open();
assistant.close();
assistant.play('eat');
assistant.setSize('large');
assistant.setVisible(false);
assistant.resetPosition();
assistant.remove();
```

也支持原生标签 dafeiyu-assistant，配置 endpoint 和 assets-base 属性。不同实例请设置不同 storageKey。支持事件 dafeiyu:open、dafeiyu:close、dafeiyu:action、dafeiyu:mode、dafeiyu:settings。

### 接自己的聊天后端

代理收到的 JSON：

```json
{
  "messages": [{ "role": "user", "content": "你好" }],
  "context": { "title": "标题", "url": "页面地址", "content": "用户附上的正文" }
}
```

context 仅在用户主动附上页面时存在。组件支持本项目的 SSE mode / delta / done 事件、标准 Chat Completions choices[0].delta.content + [DONE] 流，或 JSON {"reply":"回复内容"}。文本按纯文本渲染，不执行模型生成的 HTML。

为了减少上下文发送量，每次发送最近至多 20 条消息，最多保留 30 条浏览器历史；服务端额外限制上下文总量。聊天记录保存在当前网站的 localStorage 中，使用「新对话」可清除记录。敏感页面可用 data-private 标记排除区域；最好在允许引用的正文容器上显式添加 data-assistant-context。

## 验证

```bash
npm run build
npm test
```

测试包含 Node 服务端测试，以及 Edge 桌面 / 手机尺寸的浏览器测试。默认使用系统安装的 Edge；没有 Edge 时可在 playwright.config.ts 移除 channel 并运行 npx playwright install chromium。

需要更新视觉检查图时，在开发服务运行期间执行 node scripts/visual-check.mjs，输出位于 .artifacts/。

## 主要文件

| 文件                             | 用途                           |
| -------------------------------- | ------------------------------ |
| src/widget.ts / src/widget.css   | 可独立使用的悬浮助手           |
| src/embed.ts                     | 自动挂载脚本与公开 API         |
| src/stream.ts                    | JSON / SSE 回复解析            |
| src/pet.ts                       | 动画播放器与静态回退           |
| src/main.ts / src/style.css      | 中文体验页                     |
| server/app.mjs / server/chat.mjs | 服务端代理、校验与本地体验回复 |
| public/pet/                      | 固定上游版本的角色动作         |
| public/licenses/                 | 素材声明与字体授权             |

## 素材与鸣谢

- 交互参考与动画来源：MerZlin/dsh-pet-indesktop，固定提交 34d810b1eadd98d00e7cb9b3b51428a45b5bf03e。
- 原始动作来源：PC2005-cloud/dsh-pet。角色 OC「溟月」出自画师上善无形，社区整理制作。
- 上游第三方声明明确限定角色动画为个人非商业使用，并要求保留署名与来源。商业网站请替换资源或获得权利人许可。上游代码的 MIT 声明不应误当作角色素材的商业许可。
- Noto Serif SC 中文标题字体子集来自 Google Fonts，使用 SIL Open Font License。完整声明随项目保留。

更多来源说明见 public/licenses/ASSETS.md 与 upstream-THIRD_PARTY_NOTICES.md。当前在 Windows Edge 验证了透明视频、交互与响应式布局；其他浏览器尚未实机验证。
