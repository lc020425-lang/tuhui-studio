// Read-only preview fixtures + optional live NewAPI image-to-image gateway for Virtual Try-On testing.
const crypto = require('node:crypto');
const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');

dns.setDefaultResultOrder('ipv4first');

function normalizeOpenAIBaseUrl(raw) {
  const t = String(raw || '').trim().replace(/\/+$/, '');
  if (!t) return '';
  return /\/v1$/i.test(t) ? t : `${t}/v1`;
}

const LIVE_IMAGE_BASE_URL = normalizeOpenAIBaseUrl(process.env.PREVIEW_IMAGE_BASE_URL || '');
const LIVE_IMAGE_API_KEY = String(process.env.PREVIEW_IMAGE_API_KEY || '').trim();
const LIVE_IMAGE_DEFAULT_MODEL = String(process.env.PREVIEW_IMAGE_MODEL || 'gpt-image-2').trim() || 'gpt-image-2';
const HAS_LIVE_IMAGE_GATEWAY = Boolean(LIVE_IMAGE_BASE_URL && LIVE_IMAGE_API_KEY);

const now = Date.now();
const iso = offsetMinutes => new Date(now - offsetMinutes * 60_000).toISOString();
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
const quota = { used: 4, limit: 50, remaining: 46, site: { used: 12, limit: 100, remaining: 88 } };
const profile = { id: 'migration-preview', username: 'preview', displayName: '界面预览', email: 'preview@example.test', createdAt: '2026-10-24', dailyGenerationQuota: 50, permissions, quota };
const runtime = { active: 0, limit: 4, queued: 0, images: { active: 0, queued: 0 }, degraded: false, redis: 'ok', worker: 'ok', workers: 1 };
const site = { site_name: '图绘', site_desc: '本地整合版', max_daily_gen: '100', max_ai_concurrency: '4', allow_public: 'true', announcement_enabled: 'true', announcement_title: '平台更新通知', announcement_content: '新版界面已上线：结果图更大、参数更紧凑。\n如遇问题可通过右上角「反馈」告诉我们。', announcement_revision: 'preview-1' };
const imageModels = HAS_LIVE_IMAGE_GATEWAY
  ? Array.from(new Set([LIVE_IMAGE_DEFAULT_MODEL, 'gpt-image-2', 'gpt-image-2.5', 'gpt-image-1.5']))
  : ['gpt-image-2', 'gemini-3-pro-image-preview-long-model-name', 'seedream-4.0'];
const imageProvider = {
  provider: HAS_LIVE_IMAGE_GATEWAY ? 'custom-newapi' : 'custom-gateway',
  label: HAS_LIVE_IMAGE_GATEWAY ? '实时图像网关 (本地预览)' : '团队图像渠道',
  models: imageModels,
  aspectRatios: Object.fromEntries(imageModels.map(model => [model, ['3:4', '2:3', '1:1', '4:3', '16:9', '9:16']])),
  capabilities: Object.fromEntries(imageModels.map(model => [model, { textToImage: true, imageToImage: true, maskEditing: true, strength: false }])),
};
const videoProvider = { provider: 'agnes-video', label: 'Agnes 视频', models: ['agnes-video-1', 'grok-imagine-video'], capabilities: { 'agnes-video-1': { textToVideo: true, imageToVideo: true, keyframes: true }, 'grok-imagine-video': { textToVideo: true, imageToVideo: true, keyframes: false } } };

// Sample product-like images (SVG), varied ratios and palettes.
const palettes = [['#f3ede4', '#d9cbb8', '#8c6f56'], ['#e7eef6', '#bfd2e6', '#3e6a99'], ['#f2e8ef', '#dcc3d4', '#9b4f7c'], ['#e9f1ea', '#c3dbc7', '#3f7a52'], ['#f6efe3', '#ead6b8', '#b0742f'], ['#ececf3', '#cfd0e2', '#4c4f8f'], ['#f4ebe6', '#e3c9bd', '#a35a3c'], ['#e8f0f0', '#bfd9d8', '#2f7471']];
const ratios = [[1, 1], [3, 4], [4, 3], [1, 1], [9, 16], [16, 9], [3, 4], [1, 1]];
function sampleSvg(index) {
  const [bg, mid, ink] = palettes[index % palettes.length];
  const [rw, rh] = ratios[index % ratios.length];
  const w = 1024, h = Math.round(1024 * rh / rw);
  const cx = w / 2, cy = h * 0.54, pw = Math.min(w, h) * 0.3, ph = Math.min(w, h) * 0.46;
  const shape = index % 3 === 0
    ? `<rect x="${cx - pw / 2}" y="${cy - ph / 2}" width="${pw}" height="${ph}" rx="${pw * 0.16}" fill="${ink}"/><rect x="${cx - pw / 2}" y="${cy - ph / 2 - ph * 0.12}" width="${pw}" height="${ph * 0.16}" rx="${pw * 0.08}" fill="${mid}"/>`
    : index % 3 === 1
      ? `<ellipse cx="${cx}" cy="${cy}" rx="${pw * 0.62}" ry="${ph * 0.42}" fill="${ink}"/><ellipse cx="${cx - pw * 0.2}" cy="${cy - ph * 0.12}" rx="${pw * 0.14}" ry="${ph * 0.08}" fill="#fff" opacity=".35"/>`
      : `<path d="M${cx - pw * 0.42} ${cy + ph * 0.45} L${cx - pw * 0.3} ${cy - ph * 0.3} Q${cx} ${cy - ph * 0.62} ${cx + pw * 0.3} ${cy - ph * 0.3} L${cx + pw * 0.42} ${cy + ph * 0.45} Z" fill="${ink}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${bg}"/><stop offset="1" stop-color="${mid}"/></linearGradient>
<radialGradient id="l" cx=".3" cy=".2" r=".9"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
<rect width="${w}" height="${h}" fill="url(#g)"/><rect width="${w}" height="${h}" fill="url(#l)"/>
<ellipse cx="${cx}" cy="${cy + ph * 0.5}" rx="${pw * 0.75}" ry="${ph * 0.07}" fill="#000" opacity=".16"/>${shape}
<rect x="${cx - pw * 0.3}" y="${cy - ph * 0.08}" width="${pw * 0.6}" height="${ph * 0.12}" rx="6" fill="#fff" opacity=".22"/></svg>`;
}
const image = index => `/uploads/demo/${index}.svg`;

// ── Real External Model-Design Catalog Loader (ai-pose-gallery.anhao.app) ──
const EXTERNAL_LIB_BASE = process.env.MODEL_LIBRARY_SOURCE_URL || 'https://ai-pose-gallery.anhao.app';
const ALLOWED_MEDIA_ORIGINS = new Set([
  'https://ai-pose-gallery.anhao.app',
  'https://ai-pose-gallery.pages.dev',
  'https://ai-pose-depth-gallery.pages.dev',
  'https://ai-costume-gallery.pages.dev',
  'https://ai-costume-anime-gallery.pages.dev',
  'https://ai-portrait-gallery.pages.dev',
  'https://charadb-2fi.pages.dev',
]);
const SENSITIVE_POSE_SYSTEMS = new Set(['全身单人・性感系', '双人缠绵']);
const SENSITIVE_COSTUME_CATEGORIES = new Set(['内衣・睡衣', '性感穿搭']);
const ANGLE_ORDER = ['正面', '斜前', '侧面', '背面', '俯视', '仰视'];

let extCache = null;
let extLoading = null;

function cleanRef(raw) {
  if (!raw) return '';
  const t = String(raw).trim();
  return /^https?:\/\//i.test(t) ? t : t.replace(/^\/+/, '');
}
function mediaProxyUrl(ref) {
  return ref ? `/api/model-design/external-media?ref=${encodeURIComponent(ref)}` : '';
}
function toDepthThumbRef(raw) {
  if (!raw || /^https?:\/\//i.test(raw)) return '';
  const c = raw.replace(/^\/+/, '');
  if (c.startsWith('thumbs/depth/')) return c;
  if (c.startsWith('thumbs/')) return 'thumbs/depth/' + c.slice('thumbs/'.length).replace(/\.(jpe?g|png)$/i, '.webp');
  return '';
}
function toDepthImageRef(raw) {
  if (!raw || /^https?:\/\//i.test(raw)) return '';
  const c = raw.replace(/^\/+/, '');
  if (c.startsWith('img/depth/')) return c;
  if (c.startsWith('img/')) return 'img/depth/' + c.slice('img/'.length).replace(/\.(png|jpe?g)$/i, '.webp');
  return '';
}
function countSortedFacets(values, limit = 60) {
  const map = new Map();
  for (const v of values) { if (v) map.set(v, (map.get(v) || 0) + 1); }
  return [...map.entries()].map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'zh-CN')).slice(0, limit);
}
function paginateList(items, page = 1, pageSize = 36) {
  const safeSize = Math.min(Math.max(Number(pageSize) || 36, 1), 120);
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / safeSize));
  const safePage = Math.min(Math.max(Number(page) || 1, 1), totalPages);
  const start = (safePage - 1) * safeSize;
  return { items: items.slice(start, start + safeSize), page: safePage, pageSize: safeSize, total, totalPages };
}
function matchesSearch(text, q) {
  if (!q) return true;
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(term => text.includes(term));
}

async function fetchCatalogJson(file) {
  const res = await fetch(`${EXTERNAL_LIB_BASE}/data/${file}`, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) return null;
  return res.json();
}

async function getExternalCatalog() {
  if (extCache && Date.now() - extCache.loadedAt < 30 * 60_000) return extCache;
  if (extLoading) return extLoading;
  extLoading = (async () => {
    try {
      const [posesRaw, cGia, cShisei, cGiaAnime, cAnime, portraitsRaw] = await Promise.all([
        fetchCatalogJson('pose-zh.json').catch(() => null),
        fetchCatalogJson('costume-zh.json').catch(() => null),
        fetchCatalogJson('costume-shisei-zh.json').catch(() => null),
        fetchCatalogJson('costume-gia-anime-zh.json').catch(() => null),
        fetchCatalogJson('costume-anime-zh.json').catch(() => null),
        fetchCatalogJson('portrait-zh.json').catch(() => null),
      ]);
      const poses = Array.isArray(posesRaw) ? posesRaw.filter(i => i && i.id && i['原图']).map(item => {
        const thumbRef = cleanRef(item['缩略图']);
        const imageRef = cleanRef(item['原图'] || item['缩略图']);
        const depthThumbRef = toDepthThumbRef(thumbRef);
        const depthImageRef = toDepthImageRef(imageRef);
        return {
          id: item.id, source: 'external', system: item['体系'] || '全身单人・标准系', poseNumber: item['姿势编号'] || '',
          category: item['分类'] || '其他', name: item['姿势名称'] || item.id, angle: item['角度'] || '正面',
          promptHint: `${item['姿势名称'] || ''}（${item['角度'] || '正面'}）`.trim(),
          isNsfw: SENSITIVE_POSE_SYSTEMS.has(item['体系'] || ''), hasDepth: Boolean(depthImageRef),
          thumbUrl: mediaProxyUrl(thumbRef), imageUrl: mediaProxyUrl(imageRef),
          depthThumbUrl: mediaProxyUrl(depthThumbRef), depthImageUrl: mediaProxyUrl(depthImageRef),
          rawImageRef: imageRef, rawDepthRef: depthImageRef,
          searchText: (item['检索'] || `${item.id} ${item['体系']} ${item['分类']} ${item['姿势名称']} ${item['角度']}`).toLowerCase(),
        };
      }) : [];

      const normCostumes = (arr, defSrc, defPri) => Array.isArray(arr) ? arr.filter(i => i && i.id).map(item => {
        const catalogSource = item.source || defSrc;
        const primaryCategory = item['一级分类'] === '二次元' || defPri === '二次元' ? '二次元' : '现实';
        const views = Array.isArray(item.views) && item.views.length ? item.views.map(v => {
          const vt = cleanRef(v['缩略图']);
          const vi = cleanRef(v['预览图'] || v['原图'] || v['缩略图']);
          return { id: v.id, label: v.label, thumbUrl: mediaProxyUrl(vt), imageUrl: mediaProxyUrl(vi), rawImageRef: vi };
        }) : undefined;
        const thumbRef = cleanRef(item['缩略图']) || (views && views[0] ? cleanRef(item.views[0]['缩略图']) : '');
        const imageRef = cleanRef(item['预览图'] || item['原图'] || item['缩略图']) || (views && views[0] ? views[0].rawImageRef : '');
        const tags = Array.isArray(item['标签']) ? item['标签'] : [];
        return {
          id: item.id, source: 'external', catalogSource, primaryCategory, category: item['分类'] || '其他',
          name: item['服装名称'] || item.id, tags, promptHint: (item['关键词'] || item['服装名称'] || '').trim(),
          isNsfw: Boolean(item['敏感']) || SENSITIVE_COSTUME_CATEGORIES.has(item['分类'] || ''),
          thumbUrl: mediaProxyUrl(thumbRef), imageUrl: mediaProxyUrl(imageRef), rawImageRef: imageRef,
          ...(views ? { views } : {}),
          searchText: (item['检索'] || `${item.id} ${item['分类']} ${item['服装名称']} ${tags.join(' ')} ${item['关键词'] || ''}`).toLowerCase(),
        };
      }).filter(i => i.thumbUrl || i.imageUrl) : [];

      const costumes = [
        ...normCostumes(cGia, 'gia', '现实'),
        ...normCostumes(cShisei, 'shisei', '现实'),
        ...normCostumes(cGiaAnime, 'gia-anime', '二次元'),
        ...normCostumes(cAnime, 'charadb', '二次元'),
      ];

      const portraits = Array.isArray(portraitsRaw) ? portraitsRaw.filter(i => i && i.id && i['原图']).map(item => {
        const thumbRef = cleanRef(item['缩略图'] || item['原图']);
        const imageRef = cleanRef(item['原图'] || item['缩略图']);
        return {
          id: item.id, source: 'external', zone: item['分区'] || '正脸参考', hairLength: item['发长'] || '中发',
          hairstyle: item['发型名称'] || '标准款', title: item['标题'] || `${item['发长'] || ''}・${item['发型名称'] || item.id}`,
          promptHint: `${item['发长'] || ''}${item['发型名称'] ? `，${item['发型名称']}` : ''}${item['分区'] ? `，${item['分区']}` : ''}`.trim(),
          featured: Boolean(item['精选']), popular: Boolean(item['热门']), isNsfw: false,
          width: Number(item['宽']) || 0, height: Number(item['高']) || 0,
          thumbUrl: mediaProxyUrl(thumbRef), imageUrl: mediaProxyUrl(imageRef), rawImageRef: imageRef,
          searchText: (item['检索'] || `${item.id} ${item['分区']} ${item['发长']} ${item['发型名称']} ${item['标题']}`).toLowerCase(),
        };
      }) : [];

      if (poses.length || costumes.length || portraits.length) {
        extCache = { loadedAt: Date.now(), poses, costumes, portraits, ok: true };
        return extCache;
      }
      return null;
    } catch {
      return null;
    } finally {
      extLoading = null;
    }
  })();
  return extLoading;
}

const prompts = [
  '米白色磨砂保温杯放在原木桌面，清晨柔和侧光，背景浅米色，保留杯身 Logo，画面干净留白',
  '蓝色陶瓷咖啡杯，白底主图，主体完整清晰，柔和布光，不添加文字',
  '护手霜套装礼盒，节日营销海报，暖色调，预留标题区域',
  '运动水壶细节特写，突出磨砂质感与防滑纹理，浅灰背景',
  '香薰蜡烛在卧室床头柜上的生活场景，暖光氛围，竖版构图',
  '无线耳机充电盒横版海报，科技蓝渐变背景，金属质感高光',
  '手工皂三件套，自然光平铺俯拍，植物点缀',
  '儿童保温饭盒，白底主图，正面 45 度视角',
];
const galleryItems = Array.from({ length: 16 }, (_, index) => {
  const [rw, rh] = ratios[index % ratios.length];
  return {
    id: 'g' + index, prompt: prompts[index % prompts.length], style: 'default', width: 1024, height: Math.round(1024 * rh / rw),
    imageUrl: image(index % 8), thumbnailUrl: image(index % 8), provider: 'custom-gateway', createdAt: iso(index * 140),
    lifecycle: 'kept', kept: index % 3 === 0, keptAt: index % 3 === 0 ? iso(index * 130) : null, galleryGroupId: null,
    userId: ['preview-designer', 'preview-marketer', profile.id][index % 3],
    ownerName: ['designer', 'marketing', 'preview'][index % 3], isMine: index % 3 === 2, isFavorite: index % 4 === 1,
  };
});
const groupedImages = galleryItems.filter(item => item.isMine).slice(0, 3);
for (const item of groupedImages) item.galleryGroupId = 'grp1';
const groups = [{ id: 'grp1', name: '商品主图', coverImageId: groupedImages[0].id, createdAt: iso(600), updatedAt: iso(300), imageCount: groupedImages.length, isMine: true, cover: groupedImages[0], images: groupedImages }];
const videos = [
  { id: 'v1', userId: profile.id, provider: 'agnes-video', model: 'agnes-video-1', prompt: '保温杯缓慢旋转展示，镜头环绕推进，柔和棚拍光线', negativePrompt: '', mode: 'text', sourceImageUrl: '', keyframeUrls: [], remoteTaskId: 'r1', remoteVideoId: '', status: 'in_progress', progress: 46, videoUrl: '', storageDir: '', error: null, width: 1152, height: 768, numFrames: 121, frameRate: 24, numInferenceSteps: 30, seed: null, completedAt: null, createdAt: iso(3), updatedAt: iso(1) },
  { id: 'v2', userId: profile.id, provider: 'agnes-video', model: 'agnes-video-1', prompt: '香薰蜡烛火焰轻轻摇曳，暖色卧室氛围', negativePrompt: '', mode: 'image', sourceImageUrl: image(4), keyframeUrls: [], remoteTaskId: 'r2', remoteVideoId: '', status: 'failed', progress: 0, videoUrl: '', storageDir: '', error: '供应商返回：内容审核未通过，请调整提示词后重试', width: 768, height: 1024, numFrames: 81, frameRate: 24, numInferenceSteps: 30, seed: 7, completedAt: null, createdAt: iso(90), updatedAt: iso(88) },
];
const skills = [
  { id: 'white-hero', name: '白底主图', description: '纯白背景、主体居中', promptSuffix: '纯白背景，主体完整。', requiresReference: false, defaultConfig: { ratio: '1:1' }, workspaces: ['workspace'] },
  { id: 'scene-life', name: '生活场景', description: '真实使用场景', promptSuffix: '自然生活场景。', requiresReference: true, defaultConfig: {}, workspaces: ['workspace', 'video'] },
];
const { handleChatPreview, sessions: attachmentSessions, fileViews } = require('./chat-attachment-preview.cjs');
const agentSessions = [
  { id: 's1', title: '保温杯三张种草图', provider: 'lang', model: 'gpt-5-mini', createdAt: iso(50), updatedAt: iso(20), messageCount: 2, lastMessagePreview: '已为你生成 3 张不同场景的种草图' },
  { id: 's2', title: '白底主图提示词优化', provider: 'lang', model: 'gpt-5-mini', createdAt: iso(400), updatedAt: iso(380), messageCount: 4, lastMessagePreview: '把这些描述换成更专业的英文出图提示词' },
  { id: 's3', title: '一个非常非常长的会话标题用于测试截断显示是否正常工作', provider: 'lang', model: 'gpt-5-mini', createdAt: iso(2000), updatedAt: iso(1900), messageCount: 6, lastMessagePreview: '好的' },
];
const agentDetail = id => ({
  session: agentSessions.find(item => item.id === id) || agentSessions[0],
  imageModels: imageModels.map(model => ({ provider: 'custom-gateway', model, label: model + ' · 团队图像渠道' })),
  messages: attachmentSessions.get(id) || [
    { id: 'm1', role: 'user', content: '给这款保温杯做三张不同场景的种草图，适合小红书竖版', status: 'completed', error: '', images: [], imageCount: 0, provider: '', model: '', createdAt: iso(22), completedAt: iso(22) },
    { id: 'm2', role: 'assistant', content: '好的，我按「清晨通勤」「办公桌面」「户外露营」三个场景各出一张 3:4 竖版图，保留杯身 Logo 和磨砂质感。第三张还在生成中，完成后会自动显示。', status: 'completed', error: '', imageCount: 3, provider: 'lang', model: 'gpt-5-mini', createdAt: iso(21), completedAt: iso(20),
      images: [
        { id: 'i1', position: 1, status: 'completed', prompt: '清晨通勤', imageUrl: image(1), thumbnailUrl: image(1), error: '', generationId: 'x1' },
        { id: 'i2', position: 2, status: 'completed', prompt: '办公桌面', imageUrl: image(6), thumbnailUrl: image(6), error: '', generationId: 'x2' },
        { id: 'i3', position: 3, status: 'running', prompt: '户外露营', imageUrl: null, thumbnailUrl: null, error: '', generationId: 'x3' },
      ] },
  ],
});
const promptItems = Array.from({ length: 8 }, (_, index) => ({ id: 'p' + index, sourceId: 'src1', title: ['白底主图通用', '节日海报', '细节特写', '生活方式场景', '极简留白', '赛博科技风', '自然植物', '高级灰'][index], prompt: prompts[index], category: '产品电商', tags: ['电商', '主图', '海报'].slice(0, (index % 3) + 1), author: 'community', coverUrl: image(index), sourceUrl: '' }));
const range = { start: '2026-10-12', end: '2026-10-25', days: 14 };
const users = ['alpha', 'designer', 'operator-long-name'].map((username, index) => ({
  id: 'u' + index, username, createdAt: iso(10000 + index * 100), isActive: index !== 2, dailyGenerationQuota: 50 + index * 25,
  permissions, usage: { today: 3 + index, total: 87 - index * 20, completed: 80 - index * 20, failed: 4 + index, pending: index, lastGeneratedAt: iso(index * 60), models: [{ provider: 'custom-gateway', providerLabel: '团队图像渠道', model: 'gpt-image-2', count: 40 }] },
}));
const logs = Array.from({ length: 6 }, (_, index) => ({ id: 'l' + index, kind: index === 4 ? 'video' : 'image', prompt: prompts[index], provider: 'custom-gateway', providerLabel: '团队图像渠道', model: imageModels[index % 3], status: ['completed', 'failed', 'running', 'completed', 'completed', 'queued'][index], duration: 31000, createdAt: iso(index * 37), thumbnailUrl: index === 4 ? undefined : image(index), userId: 'u0', username: 'designer', userDisplayName: index % 2 ? '设计同事' : null, diagnostics: JSON.stringify({ timings: { request: 120, generate: 24300, download: 800 } }) }));

const fallbackModelDesign = {
  '/api/model-design/status': {
    external: { enabled: true, mode: 'remote', sourceUrl: EXTERNAL_LIB_BASE, counts: { poses: 3254, costumes: 2538, portraits: 370 }, error: '' },
    team: { counts: { portrait: 0, costume: 0, pose: 0, product: 1 } },
  },
  '/api/model-design/catalog/portraits': {
    total: 4, page: 1, pageSize: 36, totalPages: 1, externalMode: 'remote', externalError: '',
    facets: { zones: [{ value: '正脸参考', count: 4 }], hairLengths: [{ value: '短发', count: 2 }, { value: '中长发', count: 2 }], hairstyles: [{ value: '波波头', count: 2 }, { value: '法式微卷', count: 2 }] },
    items: [
      { id: 'ext:p1', source: 'external', number: '001', title: '短发 · 清爽商业款', zone: '正脸参考', hairLength: '短发', hairstyle: '波波头', popular: true, featured: false, isNsfw: false, promptHint: '清爽商业短发女模，柔和棚拍光', thumbUrl: image(2), imageUrl: image(2), rawImageRef: 'img/p1.webp' },
      { id: 'ext:p2', source: 'external', number: '014', title: '中长发 · 都市通勤款', zone: '正脸参考', hairLength: '中长发', hairstyle: '法式微卷', popular: false, featured: true, isNsfw: false, promptHint: '都市通勤气质女模，自然光感', thumbUrl: image(4), imageUrl: image(4), rawImageRef: 'img/p2.webp' },
    ],
  },
  '/api/model-design/catalog/costumes': {
    total: 2, page: 1, pageSize: 36, totalPages: 1, externalMode: 'remote', externalError: '',
    facets: { primaryCategories: [{ value: '现实', count: 2 }], catalogSources: [{ value: 'gia', count: 2 }], categories: [{ value: '通勤西装', count: 2 }], tags: [{ value: '极简', count: 2 }] },
    items: [
      { id: 'ext:c1', source: 'external', name: '法式米白粗花呢小香风外套', primaryCategory: '现实', catalogSource: 'gia', category: '通勤西装', tags: ['法式', '秋冬'], isNsfw: false, promptHint: 'cream tweed jacket ensemble', thumbUrl: image(2), imageUrl: image(2), rawImageRef: 'img/c1.webp' },
    ],
  },
  '/api/model-design/catalog/poses': {
    total: 1, page: 1, pageSize: 36, totalPages: 1, grouped: true, externalMode: 'remote', externalError: '',
    facets: { systems: [{ value: '通用素体', count: 1 }], categories: [{ value: '站姿', count: 1 }], angles: [{ value: '正面', count: 1 }] },
    items: [
      { key: 'g-pose-1', name: '自然垂手微侧站姿', category: '站姿', system: '通用素体', poseNumber: 'P-012', variants: [
        { id: 'pose-1a', source: 'external', groupKey: 'g-pose-1', name: '自然垂手微侧站姿', category: '站姿', system: '通用素体', angle: '正面', poseNumber: 'P-012', isNsfw: false, promptHint: '自然微侧商业站姿（正面）', thumbUrl: image(1), imageUrl: image(1), rawImageRef: 'img/pose1a.png', hasDepth: false },
      ] },
    ],
  },
};

const fixtures = {
  '/api/companion/config': { mode: 'demo', message: '本地桌宠预览 · 不调用真实模型' },
  '/api/platforms/admin': { items: [{ id: 'p1', name: '演示电商平台', description: '平台管理界面示例', sortOrder: 1, isActive: true, rules: {}, rulesVersion: 1 }] },
  '/api/user-auth/me': profile, '/api/config/site': site, '/api/runtime-status': runtime,
  '/api/config/providers/image': [imageProvider], '/api/config/providers/video': [videoProvider],
  '/api/skills': { skills }, '/api/videos': { items: videos },
  '/api/gallery': { items: galleryItems, total: galleryItems.length, nextCursor: null }, '/api/gallery/groups': groups, '/api/gallery/assets': { items: [], total: 0, nextCursor: null },
  '/api/agent/models': { defaultModel: 'lang:gpt-5-mini', defaultImageModel: { provider: 'custom-gateway', model: 'gpt-image-2', label: 'gpt-image-2 · 团队图像渠道' }, items: [{ value: 'lang:gpt-5-mini', label: 'GPT-5 mini · 团队语言渠道', provider: 'lang', model: 'gpt-5-mini' }, { value: 'lang:gpt-5', label: 'GPT-5 · 团队语言渠道', provider: 'lang', model: 'gpt-5' }], imageModels: imageModels.map(model => ({ provider: 'custom-gateway', model, label: model + ' · 团队图像渠道' })) },
  '/api/agent/sessions': { items: agentSessions },
  '/api/prompt-library': { items: promptItems, total: promptItems.length, page: 1, pageSize: 24, tags: ['电商', '主图', '海报', '场景', '细节'], sources: [{ id: 'src1', name: '社区提示词', count: 8, lastError: '' }], partial: false },
  '/api/admin/skills': { skills: skills.map(skill => ({ ...skill, plannerSummary: '', instructions: '执行规则示例', enabled: true, keywords: ['主图'], action: 'generate', analysisFocus: [], taskPlan: [], qualityRules: [], source: 'builtin', sourceUrl: '', sourceRepository: '', sourcePath: '', sourceCommit: '', sourceContentHash: '', license: '', sortOrder: 0 })), builtinIds: ['white-hero'], workspaces: ['workspace', 'video', 'suite'] },
  '/api/admin/dashboard': { range, todayImages: 12, rangeSummary: { total: 248, imageSuccess: 221, kept: 96, failed: 9, pending: 3, keepRate: 43 }, providers: [{ ...imageProvider, isActive: true }, { ...videoProvider, isActive: false }], recentImages: logs.map(log => ({ ...log, imageUrl: log.thumbnailUrl })) },
  '/api/admin/usage/model-trends': { range, models: [{ key: 'custom-gateway::gpt-image-2', provider: 'custom-gateway', providerLabel: '团队图像渠道', model: 'gpt-image-2', generated: 160, kept: 70 }, { key: 'custom-gateway::seedream-4.0', provider: 'custom-gateway', providerLabel: '团队图像渠道', model: 'seedream-4.0', generated: 61, kept: 26 }], points: Array.from({ length: 14 }, (_, day) => [{ date: `2026-10-${String(12 + day).padStart(2, '0')}`, provider: 'custom-gateway', model: 'gpt-image-2', generated: 6 + (day * 7) % 13, kept: 3 + (day * 5) % 6 }, { date: `2026-10-${String(12 + day).padStart(2, '0')}`, provider: 'custom-gateway', model: 'seedream-4.0', generated: 2 + (day * 3) % 7, kept: 1 + day % 3 }]).flat() },
  '/api/admin/users/usage': { items: users, total: users.length, page: 1, totalPages: 1 },
  '/api/admin/usage/models': { models: [{ provider: 'custom-gateway', providerLabel: '团队图像渠道', model: 'gpt-image-2' }], rankings: [{ provider: 'custom-gateway', providerLabel: '团队图像渠道', model: 'gpt-image-2', total: 160, users: users.map(user => ({ userId: user.id, username: user.username, count: 40, completed: 37, failed: 3 })) }], filter: null },
  '/api/admin/logs': { items: logs, total: logs.length, page: 1, totalPages: 1 },
  '/api/admin/site-config': site, '/api/admin/storage-info': { uploadDir: 'data/uploads', videoUploadDir: 'data/videos', imageCount: 248, completedCount: 221, videoCount: 6, completedVideoCount: 4, localVideoCount: 4, totalSize: 0 },
  '/api/admin/outbound-proxy': { url: '', username: '', enabled: false, passwordConfigured: false },
  '/api/config/admin/all': [{ ...imageProvider, displayName: '团队图像渠道', kind: 'custom', apiKey: '', apiKeyConfigured: true, apiKeyHint: 'sk-…3f9a', isActive: true, baseUrl: 'https://gateway.example.test/v1', apiProtocol: 'openai-images' }],
  '/api/config/admin/language-providers': { providers: [], models: [], labels: {}, defaultModel: '' }, '/api/config/admin/language': { group: 'language', apiKey: '', apiKeyConfigured: false, models: [], model: '', baseUrl: '' },
  '/api/admin/feedback': { items: [{ id: 'f1', username: 'designer', content: '希望结果卡片能直接看到比例。', createdAt: iso(300) }] },
  '/api/prompt-library/sources': [], '/api/prompt-library/admin/sources': { sources: [{ id: 'src1', name: '社区提示词', url: 'https://example.test/prompts.json', homepage: 'https://example.test', enabled: true, custom: false }], fetchProxy: { enabled: false, prefix: 'https://ghfast.top/' } },
  '/api/config/admin/sub2api': { baseUrl: '', adminKey: '', adminKeyConfigured: false, userId: 1, models: [], catalog: [] },
  '/api/model-design/assets': { items: [] },
};

// ── Real Reference Staging & Live NewAPI Image-to-Image Virtual Try-On ──────
const stagedRefs = new Map();
const previewTryOnJobs = new Map();

function prunePreviewStores() {
  if (stagedRefs.size > 80) {
    const oldest = [...stagedRefs.keys()].slice(0, stagedRefs.size - 60);
    for (const k of oldest) stagedRefs.delete(k);
  }
  if (previewTryOnJobs.size > 60) {
    const oldest = [...previewTryOnJobs.keys()].slice(0, previewTryOnJobs.size - 40);
    for (const k of oldest) previewTryOnJobs.delete(k);
  }
}

function detectMimeAndExt(bytes, declared) {
  const ct = String(declared || '').split(';')[0].trim().toLowerCase();
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp' };
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  if (ct === 'image/png') return { mime: 'image/png', ext: 'png' };
  if (ct === 'image/webp') return { mime: 'image/webp', ext: 'webp' };
  return { mime: 'image/jpeg', ext: 'jpg' };
}

function downloadRemoteImageIPv4(targetUrl, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) {
      reject(new Error('图片重定向次数过多'));
      return;
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(targetUrl);
    } catch {
      reject(new Error('无效的图片地址'));
      return;
    }
    const client = parsedUrl.protocol === 'https:' ? https : http;
    const req = client.get(parsedUrl, {
      family: 4,
      timeout: 35_000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'image/webp,image/png,image/jpeg,image/*,*/*;q=0.8',
      },
    }, res => {
      const code = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
        res.resume();
        const nextUrl = new URL(res.headers.location, parsedUrl).toString();
        resolve(downloadRemoteImageIPv4(nextUrl, redirectCount + 1));
        return;
      }
      if (code < 200 || code >= 300) {
        res.resume();
        reject(new Error(`拉取上游成片返回 HTTP ${code}`));
        return;
      }
      const chunks = [];
      let total = 0;
      res.on('data', chunk => {
        total += chunk.length;
        if (total > 25 * 1024 * 1024) {
          req.destroy(new Error('上游返回图片超过 25MB'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        const { mime } = detectMimeAndExt(bytes, res.headers['content-type']);
        resolve({ bytes, mime });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('拉取上游成片连接超时')));
    req.on('error', reject);
  });
}
function resolveGptImageSize(aspectRatio) {
  if (aspectRatio === '1:1') return '1024x1024';
  if (aspectRatio === '4:3' || aspectRatio === '3:2' || aspectRatio === '16:9') return '1536x1024';
  return '1024x1536';
}

function extractImageFromOpenAIPayload(payload) {
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const found = extractImageFromOpenAIPayload(item);
      if (found) return found;
    }
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;
  const candidates = [
    ...(Array.isArray(payload.data) ? payload.data : []),
    ...(Array.isArray(payload.images) ? payload.images : []),
    ...(Array.isArray(payload.output) ? payload.output : []),
  ];
  if (payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) candidates.push(payload.data);
  if (payload.b64_json || payload.b64 || payload.base64 || payload.url) candidates.push(payload);
  for (const c of candidates) {
    if (!c || typeof c !== 'object') continue;
    const b64 = c.b64_json || c.b64 || c.base64 || (c.type === 'image_generation_call' ? c.result : null);
    if (typeof b64 === 'string' && b64.trim()) {
      const clean = b64.replace(/^data:image\/[a-z+]+;base64,/i, '').replace(/[\r\n\s]/g, '');
      const bytes = Buffer.from(clean, 'base64');
      if (bytes.length > 0) {
        const { mime } = detectMimeAndExt(bytes, c.mime_type || c.mimeType);
        return { bytes, mime };
      }
    }
    if (typeof c.url === 'string' && /^https?:\/\//i.test(c.url.trim())) {
      return { remoteUrl: c.url.trim() };
    }
  }
  return null;
}

async function sendUpstreamImageEdit(values, refs, fieldName) {
  const form = new FormData();
  for (const [k, v] of Object.entries(values)) {
    if (v !== undefined && v !== null && v !== '') form.set(k, String(v));
  }
  if (refs.length === 1 && fieldName === 'image') {
    form.set('image', new Blob([refs[0].bytes], { type: refs[0].mime }), `ref-1.${refs[0].ext}`);
  } else {
    refs.forEach((ref, idx) => {
      form.append(fieldName, new Blob([ref.bytes], { type: ref.mime }), `ref-${idx + 1}.${ref.ext}`);
    });
  }
  return fetch(`${LIVE_IMAGE_BASE_URL}/images/edits`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${LIVE_IMAGE_API_KEY}`,
      Accept: 'application/json',
    },
    body: form,
    signal: AbortSignal.timeout(240_000),
  });
}

async function runLiveImageTryOnJob(jobId, body) {
  const job = previewTryOnJobs.get(jobId);
  if (!job) return;
  if (!HAS_LIVE_IMAGE_GATEWAY) {
    job.status = 'failed';
    job.error = '本地预览尚未配置 PREVIEW_IMAGE_API_KEY / PREVIEW_IMAGE_BASE_URL';
    return;
  }

  const refIds = Array.isArray(body.referenceIds) ? body.referenceIds : [];
  const refs = refIds.map(id => stagedRefs.get(id)).filter(Boolean);
  if (refIds.length > 0 && refs.length !== refIds.length) {
    job.status = 'failed';
    job.error = '部分参考图缓存已过期，请重新点击服装试穿';
    return;
  }

  const model = String(body.model || LIVE_IMAGE_DEFAULT_MODEL).trim() || LIVE_IMAGE_DEFAULT_MODEL;
  const prompt = String(body.prompt || '').trim()
    + (body.negPrompt ? `\n\n严禁出现：${String(body.negPrompt).trim()}` : '');
  const size = resolveGptImageSize(body.aspectRatio);
  const quality = body.resolution === '1k' ? 'medium' : 'high';
  const values = { model, prompt, n: 1, size, quality };

  try {
    job.phase = 'generate';
    job.phaseStartedAt = Date.now();
    let response;
    if (refs.length > 0) {
      response = await sendUpstreamImageEdit(values, refs, 'image');
      if (!response.ok && response.status === 400 && refs.length > 1) {
        const errPreview = (await response.clone().text().catch(() => '')).slice(0, 300);
        if (/image\[\]|array|multiple|field/i.test(errPreview)) {
          response = await sendUpstreamImageEdit(values, refs, 'image[]');
        }
      }
    } else {
      response = await fetch(`${LIVE_IMAGE_BASE_URL}/images/generations`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${LIVE_IMAGE_API_KEY}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(values),
        signal: AbortSignal.timeout(240_000),
      });
    }

    const ct = (response.headers.get('content-type') || '').toLowerCase();
    const rawBuf = Buffer.from(await response.arrayBuffer());
    if (!response.ok) {
      const errText = rawBuf.toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 260);
      throw new Error(`上游生图接口返回 HTTP ${response.status}${errText ? `：${errText}` : ''}`);
    }

    let finalBytes = null;
    let finalMime = 'image/png';
    if (/^image\/(?:png|jpeg|webp)/i.test(ct) && rawBuf.length > 0) {
      finalBytes = rawBuf;
      finalMime = detectMimeAndExt(rawBuf, ct).mime;
    } else {
      const text = rawBuf.toString('utf8');
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        const events = text.split(/\r?\n/)
          .map(l => l.trim())
          .filter(l => l.startsWith('data:'))
          .map(l => l.slice(5).trim())
          .filter(l => l && l !== '[DONE]')
          .map(l => { try { return JSON.parse(l); } catch { return null; } })
          .filter(Boolean);
        parsed = events;
      }
      const extracted = extractImageFromOpenAIPayload(parsed);
      if (!extracted) {
        throw new Error('上游未返回可解析的图像数据');
      }
      if (extracted.bytes) {
        finalBytes = extracted.bytes;
        finalMime = extracted.mime;
      } else if (extracted.remoteUrl) {
        job.phase = 'download';
        job.phaseStartedAt = Date.now();
        try {
          const dl = await downloadRemoteImageIPv4(extracted.remoteUrl);
          finalBytes = dl.bytes;
          finalMime = dl.mime;
        } catch (dlErr) {
          console.warn('[preview-tryon] IPv4 proxy download fallback to direct URL:', dlErr instanceof Error ? dlErr.message : dlErr);
          job.imageUrl = extracted.remoteUrl;
          job.duration = Date.now() - job.createdAt;
          job.phase = null;
          job.status = 'completed';
          return;
        }
      }
    }

    if (!finalBytes || !finalBytes.length) {
      throw new Error('生成的图像内容为空');
    }
    job.bytes = finalBytes;
    job.mime = finalMime;
    job.imageUrl = `/api/preview-generated/${encodeURIComponent(jobId)}`;
    job.duration = Date.now() - job.createdAt;
    job.phase = null;
    job.status = 'completed';
  } catch (err) {
    job.phase = null;
    job.status = 'failed';
    job.error = err instanceof Error ? err.message : '调用实时试穿接口失败';
    console.error('[preview-tryon]', jobId, job.error);
  }
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error('请求体超出大小限制'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  if (await handleChatPreview(req, res, agentSessions, agentDetail)) return;
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  if (path.startsWith('/api/preview-generated/') && req.method === 'GET') {
    const jobId = decodeURIComponent(path.slice('/api/preview-generated/'.length));
    const job = previewTryOnJobs.get(jobId);
    if (!job || !job.bytes) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': job.mime || 'image/png',
      'Cache-Control': 'private, max-age=3600',
    }).end(job.bytes);
    return;
  }

  if (path.startsWith('/uploads/demo/')) {
    const index = Number(path.match(/(\d+)\.svg$/)?.[1] || 0);
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }).end(sampleSvg(index));
    return;
  }

  // Proxy real external reference media same-origin for <img> & Canvas stitching
  if (path === '/api/model-design/external-media' && req.method === 'GET') {
    const ref = (url.searchParams.get('ref') || '').trim();
    if (!ref || ref.includes('..')) { res.writeHead(400).end(); return; }
    let targetUrl = '';
    if (/^https?:\/\//i.test(ref)) {
      try {
        const u = new URL(ref);
        if (!ALLOWED_MEDIA_ORIGINS.has(u.origin)) { res.writeHead(403).end(); return; }
        targetUrl = u.toString();
      } catch { res.writeHead(400).end(); return; }
    } else {
      targetUrl = `${EXTERNAL_LIB_BASE}/${ref.replace(/^\/+/, '')}`;
    }
    try {
      const upstream = await fetch(targetUrl, { signal: AbortSignal.timeout(15000) });
      if (!upstream.ok) { res.writeHead(404).end(); return; }
      const buf = Buffer.from(await upstream.arrayBuffer());
      const ct = upstream.headers.get('content-type') || 'image/webp';
      res.writeHead(200, { 'Content-Type': ct, 'Cache-Control': 'public, max-age=86400' }).end(buf);
    } catch { res.writeHead(502).end(); }
    return;
  }

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  if (path === '/api/companion/chat' && req.method === 'POST') {
    let raw = '';
    req.on('data', chunk => { raw += chunk; if (raw.length > 64000) req.destroy(); });
    req.on('end', () => {
      try {
        const input = JSON.parse(raw);
        const question = input.messages?.at(-1)?.content || '';
        const attached = fileViews(input.messages?.at(-1)?.attachmentIds);
        const reply = '我在这里陪你。出图时可以先写清主体、场景、光线和想保留的细节，再补充不要出现的元素。' + (attached.length ? '\n\n已收到附件：' + attached.map(file => file.name).join('、') + '。' : '') + (input.context ? '\n\n已收到你主动附上的页面参考。' : '') + '\n\n这是本地演示回复，正式环境会使用管理员推荐的语言模型。';
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform' });
        res.write('event: mode\ndata: ' + JSON.stringify({ mode: 'demo' }) + '\n\n');
        res.write('event: delta\ndata: ' + JSON.stringify({ content: question ? reply : '先和我说句话吧。' }) + '\n\n');
        res.end('event: done\ndata: {}\n\n');
      } catch { res.writeHead(400).end(JSON.stringify({ error: '消息格式不正确' })); }
    });
    return;
  }

  // Real External Model-Design Catalog Endpoints
  if (path.startsWith('/api/model-design/') && req.method === 'GET' && path !== '/api/model-design/assets') {
    const ext = await getExternalCatalog();
    if (!ext) {
      res.end(JSON.stringify(fallbackModelDesign[path] ?? {}));
      return;
    }
    const sfw = url.searchParams.get('sfw') !== 'false';
    const source = url.searchParams.get('source') || 'all';
    const q = (url.searchParams.get('q') || '').trim();
    const page = Number(url.searchParams.get('page') || 1);
    const pageSize = Number(url.searchParams.get('pageSize') || 36);

    if (path === '/api/model-design/status') {
      res.end(JSON.stringify({
        external: { enabled: true, mode: 'remote', sourceUrl: EXTERNAL_LIB_BASE, localMounted: false, error: '', counts: { poses: ext.poses.length, costumes: ext.costumes.length, portraits: ext.portraits.length } },
        team: { counts: { portrait: 0, costume: 0, pose: 0, product: 0 } },
      }));
      return;
    }
    if (path === '/api/model-design/catalog/costumes') {
      const all = (source === 'team' ? [] : ext.costumes).filter(i => !sfw || !i.isNsfw);
      const pri = url.searchParams.get('primaryCategory') || '';
      const catSrc = url.searchParams.get('catalogSource') || '';
      const cat = url.searchParams.get('category') || '';
      const tag = url.searchParams.get('tag') || '';
      const priScoped = pri ? all.filter(i => i.primaryCategory === pri) : all;
      const srcScoped = catSrc ? priScoped.filter(i => i.catalogSource === catSrc) : priScoped;
      const facets = {
        primaryCategories: countSortedFacets(all.map(i => i.primaryCategory)),
        catalogSources: countSortedFacets(all.map(i => i.catalogSource)),
        categories: countSortedFacets(srcScoped.map(i => i.category)),
        tags: countSortedFacets(srcScoped.flatMap(i => i.tags), 36),
      };
      const filtered = srcScoped.filter(i => (!cat || i.category === cat) && (!tag || i.tags.includes(tag)) && matchesSearch(i.searchText, q));
      res.end(JSON.stringify({ ...paginateList(filtered, page, pageSize), facets, externalMode: 'remote', externalError: '' }));
      return;
    }
    if (path === '/api/model-design/catalog/portraits') {
      const all = (source === 'team' ? [] : ext.portraits).filter(i => !sfw || !i.isNsfw);
      const zone = url.searchParams.get('category') || '';
      const hairLen = url.searchParams.get('subCategory') || '';
      const hairstyle = url.searchParams.get('tag') || '';
      const featured = url.searchParams.get('featured') === 'true';
      const popular = url.searchParams.get('popular') === 'true';
      const facets = {
        zones: countSortedFacets(all.map(i => i.zone)),
        hairLengths: countSortedFacets(all.map(i => i.hairLength)),
        hairstyles: countSortedFacets(all.map(i => i.hairstyle), 60),
      };
      const filtered = all.filter(i => (!zone || i.zone === zone) && (!hairLen || i.hairLength === hairLen) && (!hairstyle || i.hairstyle === hairstyle) && (!featured || i.featured) && (!popular || i.popular) && matchesSearch(i.searchText, q));
      res.end(JSON.stringify({ ...paginateList(filtered, page, pageSize), facets, externalMode: 'remote', externalError: '' }));
      return;
    }
    if (path === '/api/model-design/catalog/poses') {
      const all = (source === 'team' ? [] : ext.poses).filter(i => !sfw || !i.isNsfw);
      const sys = url.searchParams.get('subCategory') || '';
      const cat = url.searchParams.get('category') || '';
      const angle = url.searchParams.get('angle') || '';
      const grouped = url.searchParams.get('grouped') !== 'false';
      const facets = {
        systems: countSortedFacets(all.map(i => i.system)),
        categories: countSortedFacets(all.map(i => i.category)),
        angles: countSortedFacets(all.map(i => i.angle)),
      };
      const filtered = all.filter(i => (!sys || i.system === sys) && (!cat || i.category === cat) && (!angle || i.angle === angle) && matchesSearch(i.searchText, q));
      if (grouped) {
        const gMap = new Map();
        for (const item of filtered) {
          const k = `${item.system}::${item.poseNumber || item.name}`;
          const list = gMap.get(k) || [];
          list.push(item);
          gMap.set(k, list);
        }
        const groupsList = [...gMap.entries()].map(([key, list]) => {
          list.sort((a, b) => (ANGLE_ORDER.indexOf(a.angle) === -1 ? 99 : ANGLE_ORDER.indexOf(a.angle)) - (ANGLE_ORDER.indexOf(b.angle) === -1 ? 99 : ANGLE_ORDER.indexOf(b.angle)));
          const lead = list[0];
          return { key, source: lead.source, system: lead.system, poseNumber: lead.poseNumber, category: lead.category, name: lead.name, isNsfw: lead.isNsfw, variants: list };
        });
        res.end(JSON.stringify({ ...paginateList(groupsList, page, pageSize), grouped: true, facets, externalMode: 'remote', externalError: '' }));
        return;
      }
      res.end(JSON.stringify({ ...paginateList(filtered, page, pageSize), grouped: false, facets, externalMode: 'remote', externalError: '' }));
      return;
    }
  }

  if (req.method === 'POST' && (path === '/api/generate/references' || path === '/api/workspace/references')) {
    try {
      const raw = await readRequestBody(req, 16 * 1024 * 1024);
      const parsed = JSON.parse(raw || '{}');
      const dataUri = String(parsed.image || '');
      const comma = dataUri.indexOf(',');
      const head = comma > 0 ? dataUri.slice(0, comma) : '';
      if (!/^data:image\/(?:png|jpe?g|webp);base64$/i.test(head)) {
        res.writeHead(400).end(JSON.stringify({ error: '不支持的参考图编码格式' }));
        return;
      }
      const bytes = Buffer.from(dataUri.slice(comma + 1), 'base64');
      if (!bytes.length) {
        res.writeHead(400).end(JSON.stringify({ error: '参考图内容为空' }));
        return;
      }
      const { mime, ext } = detectMimeAndExt(bytes, head.slice(5).split(';')[0]);
      prunePreviewStores();
      const id = crypto.randomUUID();
      stagedRefs.set(id, { bytes, mime, ext, createdAt: Date.now() });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }));
    } catch (err) {
      res.writeHead(400).end(JSON.stringify({ error: err instanceof Error ? err.message : '上传参考图失败' }));
    }
    return;
  }
  if (req.method === 'POST' && path === '/api/model-design/stage-reference') {
    try {
      const raw = await readRequestBody(req, 64 * 1024);
      const parsed = JSON.parse(raw || '{}');
      const ref = String(parsed.externalRef || '').trim();
      if (!ref || ref.includes('..')) {
        res.writeHead(400).end(JSON.stringify({ error: '缺少有效的服装参考图路径' }));
        return;
      }
      let targetUrl = '';
      if (/^https?:\/\//i.test(ref)) {
        const u = new URL(ref);
        if (!ALLOWED_MEDIA_ORIGINS.has(u.origin)) {
          res.writeHead(403).end(JSON.stringify({ error: '不允许的外部图片源' }));
          return;
        }
        targetUrl = u.toString();
      } else {
        targetUrl = `${EXTERNAL_LIB_BASE}/${ref.replace(/^\/+/, '')}`;
      }
      const upstream = await fetch(targetUrl, { signal: AbortSignal.timeout(20_000) });
      if (!upstream.ok) {
        res.writeHead(502).end(JSON.stringify({ error: `拉取外部服装参考图失败（HTTP ${upstream.status}）` }));
        return;
      }
      const bytes = Buffer.from(await upstream.arrayBuffer());
      const { mime, ext } = detectMimeAndExt(bytes, upstream.headers.get('content-type'));
      prunePreviewStores();
      const id = crypto.randomUUID();
      stagedRefs.set(id, { bytes, mime, ext, createdAt: Date.now() });
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }));
    } catch (err) {
      res.writeHead(502).end(JSON.stringify({ error: err instanceof Error ? err.message : '准备服装参考图失败' }));
    }
    return;
  }
  if (req.method === 'POST' && (path === '/api/generate' || path.startsWith('/api/generate/'))) {
    if (path.includes('/keep')) {
      req.resume();
      req.on('end', () => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true })));
      return;
    }
    try {
      const raw = await readRequestBody(req, 512 * 1024);
      const body = JSON.parse(raw || '{}');
      prunePreviewStores();
      const id = crypto.randomUUID();
      const nowTs = Date.now();
      previewTryOnJobs.set(id, {
        id,
        status: 'running',
        phase: 'request',
        phaseStartedAt: nowTs,
        createdAt: nowTs,
        imageUrl: '',
        error: '',
      });
      void runLiveImageTryOnJob(id, body);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id, status: 'running', pending: true }));
    } catch (err) {
      res.writeHead(400).end(JSON.stringify({ error: err instanceof Error ? err.message : '提交试穿请求失败' }));
    }
    return;
  }
  if (req.method !== 'GET') { res.writeHead(503).end(JSON.stringify({ error: '此页面使用演示数据，尚未连接真实生成服务。' })); return; }
  if (path === '/api/gallery/folders' || path === '/api/gallery' || path === '/api/gallery/groups') {
    const search = url.searchParams.get('search') || '';
    const mine = url.searchParams.get('mine') === 'true';
    const favorite = url.searchParams.get('favorite') === 'true';
    const ownerId = url.searchParams.get('ownerId');
    const visible = galleryItems.filter(item => (!search || item.prompt.includes(search)) && (!mine || item.isMine) && (!favorite || item.isFavorite) && (!ownerId || item.userId === ownerId));
    if (path === '/api/gallery/folders') {
      const byOwner = new Map();
      for (const item of visible) {
        const folder = byOwner.get(item.userId) || { ownerId: item.userId, ownerName: item.ownerName, imageCount: 0, isMine: item.isMine };
        folder.imageCount += 1;
        byOwner.set(item.userId, folder);
      }
      res.end(JSON.stringify({ folders: [...byOwner.values()].sort((a, b) => a.ownerName.localeCompare(b.ownerName, 'zh-CN')), total: visible.length }));
    } else if (path === '/api/gallery/groups') {
      const ids = new Set(visible.map(item => item.id));
      res.end(JSON.stringify(groups.map(group => { const images = group.images.filter(item => ids.has(item.id)); return { ...group, images, imagesCount: images.length, imageCount: images.length }; }).filter(group => group.imageCount)));
    } else {
      const items = visible.filter(item => !item.galleryGroupId);
      const start = url.searchParams.get('cursor') ? items.findIndex(item => item.id === url.searchParams.get('cursor')) + 1 : 0;
      const limit = Number(url.searchParams.get('limit') || 20);
      const page = items.slice(start, start + limit);
      res.end(JSON.stringify({ items: page, total: items.length, nextCursor: start + limit < items.length ? page.at(-1).id : null }));
    }
    return;
  }
  if (/^\/api\/agent\/sessions\/[^/]+$/.test(path)) { res.end(JSON.stringify(agentDetail(path.split('/').pop()))); return; }
  if (path.startsWith('/api/agent/sessions/') && path.endsWith('/events')) { res.writeHead(204).end(); return; }
  if (path.startsWith('/api/generate/status/')) {
    const jobId = decodeURIComponent(path.split('/').pop() || '');
    const job = previewTryOnJobs.get(jobId);
    if (job) {
      if (job.status === 'completed') {
        res.end(JSON.stringify({
          id: jobId,
          status: 'completed',
          phase: null,
          duration: job.duration || (Date.now() - job.createdAt),
          imageUrl: job.imageUrl,
          thumbnailUrl: job.imageUrl,
        }));
      } else if (job.status === 'failed') {
        res.end(JSON.stringify({
          id: jobId,
          status: 'failed',
          phase: null,
          error: job.error || '试穿生成失败',
          publicError: job.error || '试穿生成失败',
        }));
      } else {
        res.end(JSON.stringify({
          id: jobId,
          status: 'running',
          phase: job.phase || 'generate',
          phaseStartedAt: job.phaseStartedAt || job.createdAt,
          expectedMs: 22_000,
          imageUrl: '',
        }));
      }
      return;
    }
    res.end(JSON.stringify({ id: jobId, status: 'failed', error: '试穿任务不存在或已过期', publicError: '试穿任务不存在或已过期' }));
    return;
  }
  res.end(JSON.stringify(fixtures[path] ?? {}));
});
const port = Number(process.env.PREVIEW_PORT || 4319);
server.listen(port, '127.0.0.1', () => console.log('Fixture API on http://127.0.0.1:' + port));
module.exports = { server, profile, permissions, quota };
