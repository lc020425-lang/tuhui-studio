// Read-only preview fixtures. These local examples never call a model or write application data.
const http = require('node:http');

const now = Date.now();
const iso = offsetMinutes => new Date(now - offsetMinutes * 60_000).toISOString();
const permissions = { canUseWorkspace: true, canUseProductTools: true, canUseProductSuite: true, canUseGallery: true, canUseSharedPresets: true };
const quota = { used: 4, limit: 50, remaining: 46, site: { used: 12, limit: 100, remaining: 88 } };
const profile = { id: 'migration-preview', username: 'preview', displayName: '界面预览', email: 'preview@example.test', createdAt: '2026-10-24', dailyGenerationQuota: 50, permissions, quota };
const runtime = { active: 2, limit: 4, queued: 1, images: { active: 2, queued: 1 }, degraded: false, redis: 'ok', worker: 'ok', workers: 1 };
const site = { site_name: '图绘', site_desc: '本地整合版', max_daily_gen: '100', max_ai_concurrency: '4', allow_public: 'true', announcement_enabled: 'true', announcement_title: '平台更新通知', announcement_content: '新版界面已上线：结果图更大、参数更紧凑。\n如遇问题可通过右上角「反馈」告诉我们。', announcement_revision: 'preview-1' };
const imageModels = ['gpt-image-2', 'gemini-3-pro-image-preview-long-model-name', 'seedream-4.0'];
const imageProvider = {
  provider: 'custom-gateway', label: '团队图像渠道', models: imageModels,
  aspectRatios: Object.fromEntries(imageModels.map(model => [model, ['1:1', '3:4', '4:3', '16:9', '9:16']])),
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
  '/api/model-design/status': {
    external: { enabled: true, mode: 'remote', sourceUrl: 'https://ai-pose-gallery.anhao.app', counts: { poses: 3254, costumes: 2538, portraits: 370 }, lastError: '' },
    team: { counts: { portrait: 2, costume: 2, pose: 1, product: 2 } },
  },
  '/api/model-design/catalog/portraits': {
    total: 4, page: 1, pageSize: 36, totalPages: 1, externalMode: 'remote', externalError: '',
    facets: { zones: [{ value: '正脸参考', count: 3 }, { value: '自有模特', count: 1 }], hairLengths: [{ value: '短发', count: 2 }, { value: '中长发', count: 2 }], hairstyles: [{ value: '波波头', count: 2 }, { value: '法式微卷', count: 2 }] },
    items: [
      { id: 'team:pt1', source: 'team', assetId: 'pt1', number: 'T-01', title: '品牌签约女模 · 清冷高级感', zone: '自有模特', hairLength: '中长发', hairstyle: '法式微卷', popular: true, featured: true, isNsfw: false, promptHint: '清冷高级感亚洲女模，自然裸妆', thumbUrl: image(1), imageUrl: image(1) },
      { id: 'ext:p1', source: 'external', number: '001', title: '短发 · 清爽商业款', zone: '正脸参考', hairLength: '短发', hairstyle: '波波头', popular: true, featured: false, isNsfw: false, promptHint: '清爽商业短发女模，柔和棚拍光', thumbUrl: image(2), imageUrl: image(2), rawImageRef: 'img/p1.webp' },
      { id: 'ext:p2', source: 'external', number: '014', title: '中长发 · 都市通勤款', zone: '正脸参考', hairLength: '中长发', hairstyle: '法式微卷', popular: false, featured: true, isNsfw: false, promptHint: '都市通勤气质女模，自然光感', thumbUrl: image(4), imageUrl: image(4), rawImageRef: 'img/p2.webp' },
      { id: 'ext:p3', source: 'external', number: '028', title: '短发 · 少年感运动款', zone: '正脸参考', hairLength: '短发', hairstyle: '层次短发', popular: false, featured: false, isNsfw: false, promptHint: '清爽运动感模特', thumbUrl: image(6), imageUrl: image(6), rawImageRef: 'img/p3.webp' },
    ],
  },
  '/api/model-design/catalog/costumes': {
    total: 4, page: 1, pageSize: 36, totalPages: 1, externalMode: 'remote', externalError: '',
    facets: { primaryCategories: [{ value: '现实', count: 3 }, { value: '二次元', count: 1 }], catalogSources: [{ value: 'realistic', count: 2 }, { value: 'shisei', count: 1 }, { value: 'team', count: 1 }], categories: [{ value: '通勤西装', count: 2 }, { value: '针织连衣裙', count: 1 }, { value: '明制汉服', count: 1 }], tags: [{ value: '秋冬', count: 2 }, { value: '极简', count: 2 }, { value: '高级灰', count: 1 }] },
    items: [
      { id: 'team:cs1', source: 'team', assetId: 'cs1', name: '26秋冬羊毛廓形大衣套装', primaryCategory: '现实', catalogSource: 'team', category: '通勤西装', tags: ['秋冬', '极简', '高级灰'], isNsfw: false, promptHint: '米灰色双面羊绒廓形大衣配高领针织衫', thumbUrl: image(0), imageUrl: image(0) },
      { id: 'ext:c1', source: 'external', name: '法式米白粗花呢小香风外套', primaryCategory: '现实', catalogSource: 'realistic', category: '通勤西装', tags: ['法式', '秋冬'], isNsfw: false, promptHint: 'cream tweed jacket ensemble', thumbUrl: image(2), imageUrl: image(2), rawImageRef: 'img/c1.webp' },
      { id: 'ext:c2', source: 'external', name: '明 · 立领对襟长衫配马面裙', primaryCategory: '现实', catalogSource: 'shisei', category: '明制汉服', tags: ['国风', '织金'], isNsfw: false, promptHint: 'Ming dynasty mamianqun ensemble', thumbUrl: image(4), imageUrl: image(4), rawImageRef: 'img/c2-front.webp', views: [{ id: 'front', label: '正面', thumbUrl: image(4), imageUrl: image(4), rawImageRef: 'img/c2-front.webp' }, { id: 'back', label: '背面', thumbUrl: image(6), imageUrl: image(6), rawImageRef: 'img/c2-back.webp' }] },
      { id: 'ext:c3', source: 'external', name: '极简亚麻无袖修身长裙', primaryCategory: '现实', catalogSource: 'realistic', category: '针织连衣裙', tags: ['极简', '春夏'], isNsfw: false, promptHint: 'minimalist linen maxi dress', thumbUrl: image(1), imageUrl: image(1), rawImageRef: 'img/c3.webp' },
    ],
  },
  '/api/model-design/catalog/poses': {
    total: 3, page: 1, pageSize: 36, totalPages: 1, grouped: true, externalMode: 'remote', externalError: '',
    facets: { systems: [{ value: '通用素体', count: 2 }, { value: '电商手持', count: 1 }], categories: [{ value: '站姿', count: 2 }, { value: '坐姿', count: 1 }], angles: [{ value: '正面', count: 3 }, { value: '斜前', count: 2 }] },
    items: [
      { key: 'g-pose-1', name: '自然垂手微侧站姿', category: '站姿', system: '通用素体', poseNumber: 'P-012', variants: [
        { id: 'pose-1a', source: 'external', groupKey: 'g-pose-1', name: '自然垂手微侧站姿', category: '站姿', system: '通用素体', angle: '正面', poseNumber: 'P-012', isNsfw: false, promptHint: '自然微侧商业站姿（正面）', thumbUrl: image(1), imageUrl: image(1), rawImageRef: 'img/pose1a.png', hasDepth: true, depthThumbUrl: image(5), depthImageUrl: image(5), rawDepthRef: 'img/depth1a.webp' },
        { id: 'pose-1b', source: 'external', groupKey: 'g-pose-1', name: '自然垂手微侧站姿', category: '站姿', system: '通用素体', angle: '斜前', poseNumber: 'P-012', isNsfw: false, promptHint: '自然微侧商业站姿（斜前45度）', thumbUrl: image(6), imageUrl: image(6), rawImageRef: 'img/pose1b.png', hasDepth: true, depthThumbUrl: image(7), depthImageUrl: image(7), rawDepthRef: 'img/depth1b.webp' },
      ] },
      { key: 'g-pose-2', name: '胸前轻托商品展示姿', category: '站姿', system: '电商手持', poseNumber: 'P-048', variants: [
        { id: 'pose-2a', source: 'external', groupKey: 'g-pose-2', name: '胸前轻托商品展示姿', category: '站姿', system: '电商手持', angle: '正面', poseNumber: 'P-048', isNsfw: false, promptHint: '双手自然托举展示商品（正面）', thumbUrl: image(2), imageUrl: image(2), rawImageRef: 'img/pose2a.png', hasDepth: true, depthThumbUrl: image(3), depthImageUrl: image(3), rawDepthRef: 'img/depth2a.webp' },
      ] },
      { key: 'g-pose-3', name: '高脚凳松弛穿搭坐姿', category: '坐姿', system: '通用素体', poseNumber: 'P-105', variants: [
        { id: 'pose-3a', source: 'external', groupKey: 'g-pose-3', name: '高脚凳松弛穿搭坐姿', category: '坐姿', system: '通用素体', angle: '斜前', poseNumber: 'P-105', isNsfw: false, promptHint: '高脚凳自然穿搭展示坐姿', thumbUrl: image(4), imageUrl: image(4), rawImageRef: 'img/pose3a.png', hasDepth: false },
      ] },
    ],
  },
  '/api/model-design/assets': {
    items: [
      { id: 'pt1', kind: 'portrait', scope: 'team', name: '品牌签约女模 · 清冷高级感', category: '签约模特', subCategory: '中长发', tags: ['女装', '高级感'], promptHint: '清冷高级感亚洲女模', isNsfw: false, hasDepth: false, width: 768, height: 1024, thumbUrl: image(1), imageUrl: image(1), userId: profile.id, ownerName: 'preview', isMine: true, createdAt: iso(120) },
      { id: 'pr1', kind: 'product', scope: 'team', name: '米白磨砂随行保温杯 350ml', category: '水杯器具', subCategory: '', tags: ['爆款', '手持道具'], promptHint: '米白色磨砂不锈钢保温杯，杯身极简无字', isNsfw: false, hasDepth: false, width: 1024, height: 1024, thumbUrl: image(0), imageUrl: image(0), userId: profile.id, ownerName: 'preview', isMine: true, createdAt: iso(45) },
    ],
  },
};

const server = http.createServer(async (req, res) => {
  if (await handleChatPreview(req, res, agentSessions, agentDetail)) return;
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  if (path.startsWith('/uploads/demo/')) {
    const index = Number(path.match(/(\d+)\.svg$/)?.[1] || 0);
    res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }).end(sampleSvg(index));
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
      res.end(JSON.stringify(groups.map(group => { const images = group.images.filter(item => ids.has(item.id)); return { ...group, images, cover: images[0], imageCount: images.length }; }).filter(group => group.imageCount)));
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
  if (path.startsWith('/api/generate/status/')) { res.end(JSON.stringify({ id: path.split('/').pop(), status: 'running', phase: 'generate', phaseStartedAt: Date.now() - 12_000, expectedMs: 40_000, imageUrl: '' })); return; }
  res.end(JSON.stringify(fixtures[path] ?? {}));
});
const port = Number(process.env.PREVIEW_PORT || 4319);
server.listen(port, '127.0.0.1', () => console.log('Fixture API on http://127.0.0.1:' + port));
module.exports = { server, profile, permissions, quota };
