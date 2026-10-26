// Mock OpenAI-compatible upstream for local end-to-end checks.
// Usage: node mock-upstream.cjs <port> <mode>   mode: good | unauthorized
const http = require('http');
const sharp = require('sharp');

const port = Number(process.argv[2] || 18080);
const mode = process.argv[3] || 'good';
const log = (...args) => console.log(new Date().toISOString(), `[${port}/${mode}]`, ...args);
let imageCount = 0;

async function png(seed) {
  const colors = [[230, 80, 60], [60, 140, 230], [60, 180, 110], [240, 180, 40], [150, 90, 200]];
  const [r, g, b] = colors[seed % colors.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024">
    <rect width="1024" height="1024" fill="rgb(${r},${g},${b})"/>
    <circle cx="512" cy="512" r="300" fill="white" opacity="0.85"/>
    <text x="512" y="540" font-size="96" text-anchor="middle" fill="black">MOCK ${seed}</text></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

function readBody(req) {
  return new Promise(resolve => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function textOf(message) {
  if (typeof message.content === 'string') return message.content;
  return (message.content || []).filter(part => part.type === 'text').map(part => part.text).join('\n');
}

function plannerPlan(userText) {
  let payload = {};
  try { payload = JSON.parse(userText); } catch { /* not JSON */ }
  const models = payload.availableModels || [];
  const model = (models.find(item => item.imageToImage) || models[0] || { id: '' }).id;
  if (/你好|hello/i.test(payload.requirement || '')) {
    return { intent: 'conversation', reply: '你好！描述商品和用途，我来规划整套图。', decisions: [], deliverables: [] };
  }
  const refs = /无参考图/.test(payload.referenceImages || '无参考图') ? false : true;
  return {
    intent: 'generation',
    reply: '我会先出一张白底主图，再出一张场景图，并配一段卖点文案。',
    foundation: {
      brief: { objective: payload.requirement || '商品图', audience: '通勤白领', usage: '电商主图', coreMessage: '保温', constraints: ['保持商品一致'], referenceStrategy: refs ? '参考图为商品事实' : '无' },
      direction: { summary: '清爽克制', style: '商业摄影', composition: '居中留白', colors: ['雾蓝', '暖白'], lighting: '柔和侧光', keywords: ['质感'], avoid: ['文字', '水印'] },
    },
    decisions: [{ label: '模型', value: model, reason: '模拟规划' }, { label: '画幅', value: '1:1', reason: '主图规范' }],
    deliverables: [
      { title: '白底主图', type: 'image', model, prompt: '保温杯白底主图，柔和侧光', negativePrompt: '变形', count: 1, ratio: '1:1', quality: 'high', useReferences: refs },
      { title: '通勤场景图', type: 'image', model, prompt: '办公桌上的保温杯，窗边自然光', negativePrompt: '', count: 2, ratio: '1:1', quality: 'high', useReferences: refs },
      { title: '卖点文案', type: 'text', model: '', prompt: '写 3 条卖点短句', negativePrompt: '', count: 1, ratio: '1:1', useReferences: false },
    ],
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  const body = await readBody(req);
  if (mode === 'unauthorized' && url.pathname !== '/v1/models') {
    log('401', req.method, url.pathname);
    return send(res, 401, { error: { message: 'invalid api key (mock)' } });
  }
  if (req.method === 'GET' && url.pathname === '/v1/models') {
    return send(res, 200, { data: ['gpt-image-2', 'seedream-4', 'mock-chat'].map(id => ({ id, object: 'model' })) });
  }
  if (req.method === 'POST' && (url.pathname === '/v1/images/generations' || url.pathname === '/v1/images/edits')) {
    imageCount += 1;
    log('image', url.pathname, `#${imageCount}`, `${body.length} bytes in`);
    await new Promise(resolve => setTimeout(resolve, 800));
    const image = await png(imageCount);
    return send(res, 200, { created: Date.now(), data: [{ b64_json: image.toString('base64') }] });
  }
  if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
    const request = JSON.parse(body.toString('utf8') || '{}');
    const messages = request.messages || [];
    const system = textOf(messages.find(item => item.role === 'system') || { content: '' });
    const user = textOf([...messages].reverse().find(item => item.role === 'user') || { content: '' });
    const images = messages.flatMap(item => Array.isArray(item.content) ? item.content.filter(part => part.type === 'image_url') : []).length;
    let content;
    if (/电商创作流程的第 [1-4] 步/.test(system)) {
      const step = Number(system.match(/第 ([1-4]) 步/)[1]);
      let payload = {}; try { payload = JSON.parse(user); } catch {}
      log('workflow-step', String(step), images + ' images');
      const model = (payload.availableModels?.find(m => m.imageToImage) || payload.availableModels?.[0])?.id;
      const responses = [
        { summary: '参考图中的雾蓝色保温杯', facts: [{ label: '杯身颜色', value: '雾蓝色', source: 'image', reference: 1, anchor: true }, { label: '材质', value: '未确认', source: 'unknown', reference: null, anchor: false }], texts: [] },
        { audience: '通勤人群（建议）', motivation: '便于日常携带（建议）', points: [{ text: '展示' + (payload.product?.facts?.[0]?.value || '商品') + '杯身', source: 'image', evidence: 'fact-1' }] },
        { palette: '雾蓝和暖白', lighting: '柔和侧光', background: '浅色桌面', camera: '45 度侧前视角' },
        { shots: ['主图', '场景图', '细节图'].map((title, i) => ({ title, purpose: '展示商品外观和编织细节', pointIds: ['point-1'], referenceIndices: [1], prompt: title + '，商品完整清晰', model, ratio: '1:1' })) },
      ];
      content = JSON.stringify(responses[step - 1]);
    } else if (system.includes('你是 Product Image Reviewer')) {
      const userMessage = [...messages].reverse().find(item => item.role === 'user');
      let payload = {}; try { payload = JSON.parse(Array.isArray(userMessage.content) ? userMessage.content.find(p => p.type === 'text').text : userMessage.content); } catch {}
      log('workflow-check', images + ' images');
      content = JSON.stringify({ schema_version: '1.0', task_id: payload.task_id, candidate_id: payload.candidate_id, checks: (payload.requirements || []).map(rule => {
        const file = (payload.file_checks || []).find(c => c.rule_id === rule.rule_id);
        const status = file?.status || (rule.rule_id.startsWith('identity.fact-') ? 'fail' : 'pass');
        return { rule_id: rule.rule_id, status, severity: rule.severity, evidence: file?.evidence || (status === 'fail' ? '杯身颜色与商品图存在差异（模拟）' : '与给定规则一致（模拟）'), source_image_ids: payload.image_order || [], fix: status === 'fail' ? file?.fix || '恢复原始商品图的杯身颜色' : status === 'uncertain' ? file?.fix || '请人工补充对应参考资料' : '' };
      }), repair_instruction: '只修正与原图不一致的杯身颜色，保留已经合格的部分' });
    } else if (system.includes('电商创作 Agent')) {
      log('planner', `${images} image(s)`);
      content = JSON.stringify(plannerPlan(user));
    } else if (system.includes('compare an ecommerce generation')) {
      log('review', `${images} image(s)`);
      content = JSON.stringify({ fidelity: 52, commercial: 80, comment: '主体颜色偏差（模拟）', improvements: ['恢复雾蓝色杯身'] });
    } else if (system.includes('第三方 Skill 文档')) {
      content = JSON.stringify({ name: '产品白底图', description: '生成干净的白底图', plannerSummary: '需要白底主图时', instructions: '商品居中\n背景纯白\n柔和布光\n保留材质', promptSuffix: '白底居中柔光', keywords: ['白底', '主图'], workspaces: ['agent', 'workspace'], action: 'generate', requiresReference: false, defaultConfig: { ratio: '1:1' } });
    } else {
      log('chat');
      content = '1. 12 小时长效保温\n2. 单手一键开盖\n3. 316 不锈钢内胆';
    }
    return send(res, 200, { id: 'mock', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] });
  }
  log('404', req.method, url.pathname);
  send(res, 404, { error: { message: 'not found' } });
});

server.listen(port, '127.0.0.1', () => log('listening'));
