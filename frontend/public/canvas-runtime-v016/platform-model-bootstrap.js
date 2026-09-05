const STORE_KEY = 'infinite-canvas:ai_config_store';
const BRIDGE_TYPE = 'ai-drawing-platform:canvas-image-generate';
const BRIDGE_RESULT_TYPE = 'ai-drawing-platform:canvas-image-result';
const BRIDGE_ACK_TYPE = 'ai-drawing-platform:canvas-image-ack';

function platformScript(provider) {
  return `const requestId = "canvas-" + Date.now() + "-" + Math.random().toString(36).slice(2);\nreturn await new Promise((resolve, reject) => {\n  let acknowledged = false;\n  const timer = setTimeout(() => { cleanup(); reject(new Error("平台生成任务超时")); }, 10 * 60 * 1000);\n  const ackTimer = setTimeout(() => { if (!acknowledged) { cleanup(); reject(new Error("主页面版本过旧，请按 Ctrl+F5 刷新后重试")); } }, 10000);\n  const cleanup = () => { clearTimeout(timer); clearTimeout(ackTimer); window.removeEventListener("message", onMessage); };\n  const onMessage = (event) => {\n    if (event.origin !== window.location.origin || event.source !== window.parent) return;\n    const data = event.data;\n    if (!data || data.requestId !== requestId) return;\n    if (data.type === "${BRIDGE_ACK_TYPE}") { acknowledged = true; clearTimeout(ackTimer); return; }\n    if (data.type !== "${BRIDGE_RESULT_TYPE}") return;\n    cleanup();\n    if (data.ok) resolve(data.images || []);\n    else reject(new Error(data.error || "平台生成失败"));\n  };\n  window.addEventListener("message", onMessage);\n  if (signal) signal.addEventListener("abort", () => { cleanup(); reject(new DOMException("Aborted", "AbortError")); }, { once: true });\n  window.parent.postMessage({ type: "${BRIDGE_TYPE}", requestId, provider: ${JSON.stringify(provider)}, model, prompt, images, mask, params, bridgeVersion: 3 }, window.location.origin);\n});`;
}

function parsePersisted() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch { return {}; }
}

function modelPriority(name) {
  return /(^|[^a-z])gpt(?:-|$)/i.test(name) ? 0 : 1;
}

async function installPlatformModels() {
  const response = await fetch('/api/config/providers/image', { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`共享模型目录加载失败 (${response.status})`);
  const providers = await response.json();
  const channels = Array.isArray(providers) ? providers.flatMap(provider => {
    const providerId = typeof provider?.provider === 'string' ? provider.provider : '';
    const models = Array.isArray(provider?.models) ? provider.models
      .filter(model => typeof model === 'string' && model.trim())
      .map(model => model.trim())
      .sort((left, right) => modelPriority(left) - modelPriority(right) || left.localeCompare(right, 'zh-CN'))
      .map(model => ({ name: model, capability: 'image', script: platformScript(providerId) })) : [];
    return providerId && models.length ? [{
      id: `platform-${providerId}`,
      name: `${provider?.label || providerId}（平台共享）`,
      baseUrl: providerId,
      apiKey: 'platform-managed',
      apiFormat: 'openai',
      models,
    }] : [];
  }).sort((left, right) => {
    const leftGpt = left.models.filter(model => modelPriority(model.name) === 0).length;
    const rightGpt = right.models.filter(model => modelPriority(model.name) === 0).length;
    return Number(rightGpt > 0) - Number(leftGpt > 0)
      || rightGpt - leftGpt
      || left.name.localeCompare(right.name, 'zh-CN');
  }) : [];
  if (!channels.length) throw new Error('管理员尚未启用共享绘图模型');
  const models = channels.flatMap(channel => channel.models.map(model => `${channel.id}::${model.name}`));
  const previous = parsePersisted();
  const previousConfig = previous?.state?.config || {};
  const available = new Set(models);
  const preferred = available.has(previousConfig.imageModel) ? previousConfig.imageModel : models[0];
  const config = {
    ...previousConfig,
    channelMode: 'local',
    baseUrl: channels[0].baseUrl,
    apiKey: 'platform-managed',
    apiFormat: 'openai',
    channels,
    models,
    model: preferred,
    imageModel: preferred,
  };
  localStorage.setItem(STORE_KEY, JSON.stringify({ ...previous, state: { ...(previous.state || {}), config }, version: previous.version || 0 }));
  document.documentElement.dataset.platformModels = 'ready';
}

try {
  await installPlatformModels();
} catch (error) {
  console.error('[canvas-platform] shared models unavailable', error);
  document.documentElement.dataset.platformModels = 'unavailable';
}

await import('/canvas-runtime-v016/assets/index-NseC9Nay-platform3.js');
