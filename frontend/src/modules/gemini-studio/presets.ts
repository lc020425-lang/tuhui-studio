import type {
  GeminiAspectRatio,
  GeminiImageSize,
  GeminiReferenceRole,
  GeminiThinkingLevel,
} from './types';

export interface RatioDescriptor {
  value: GeminiAspectRatio;
  label: string;
  hint: string;
  group: 'standard' | 'panoramic';
  w: number;
  h: number;
}

export const GEMINI_RATIO_DESCRIPTORS: readonly RatioDescriptor[] = [
  { value: '1:1', label: '1:1', hint: '方图主图', group: 'standard', w: 1, h: 1 },
  { value: '4:5', label: '4:5', hint: '竖版社媒', group: 'standard', w: 4, h: 5 },
  { value: '5:4', label: '5:4', hint: '横版主图', group: 'standard', w: 5, h: 4 },
  { value: '3:4', label: '3:4', hint: '竖版海报', group: 'standard', w: 3, h: 4 },
  { value: '4:3', label: '4:3', hint: '经典横屏', group: 'standard', w: 4, h: 3 },
  { value: '2:3', label: '2:3', hint: '人像全身', group: 'standard', w: 2, h: 3 },
  { value: '3:2', label: '3:2', hint: '单反横幅', group: 'standard', w: 3, h: 2 },
  { value: '9:16', label: '9:16', hint: '手机竖屏', group: 'standard', w: 9, h: 16 },
  { value: '16:9', label: '16:9', hint: '宽屏封面', group: 'standard', w: 16, h: 9 },
  { value: '21:9', label: '21:9', hint: '电影超宽', group: 'standard', w: 21, h: 9 },
  { value: '4:1', label: '4:1', hint: '电商横幅 Banner', group: 'panoramic', w: 4, h: 1 },
  { value: '1:4', label: '1:4', hint: '竖版详情长图', group: 'panoramic', w: 1, h: 4 },
  { value: '8:1', label: '8:1', hint: '极宽通栏条幅', group: 'panoramic', w: 8, h: 1 },
  { value: '1:8', label: '1:8', hint: '极长竖版长卷', group: 'panoramic', w: 1, h: 8 },
];

export const THINKING_LEVEL_OPTIONS: ReadonlyArray<{
  value: GeminiThinkingLevel;
  label: string;
  desc: string;
}> = [
  { value: 'minimal', label: '极速', desc: '最少思考，快速出稿' },
  { value: 'low', label: '轻量', desc: '轻度构图规划' },
  { value: 'medium', label: '均衡', desc: '官方默认，质量与速度平衡' },
  { value: 'high', label: '深度精绘', desc: '复杂排版、精准文字与多物融合首选' },
];

export const REFERENCE_ROLE_OPTIONS: ReadonlyArray<{
  value: GeminiReferenceRole;
  label: string;
  shortLabel: string;
}> = [
  { value: 'reference', label: '通用参考图', shortLabel: '参考图' },
  { value: 'subject', label: '商品 / 主体保真', shortLabel: '商品主体' },
  { value: 'character', label: '人物 / 模特一致', shortLabel: '人物角色' },
  { value: 'style', label: '风格 / 光影色调', shortLabel: '风格光影' },
  { value: 'scene', label: '场景 / 环境背景', shortLabel: '场景背景' },
  { value: 'layout', label: '构图 / 版式参考', shortLabel: '构图版式' },
];

export const REFERENCE_ROLE_LABEL_MAP: Record<GeminiReferenceRole, string> = Object.fromEntries(
  REFERENCE_ROLE_OPTIONS.map(option => [option.value, option.shortLabel]),
) as Record<GeminiReferenceRole, string>;

export interface SystemInstructionPreset {
  id: string;
  label: string;
  instruction: string;
}

export const SYSTEM_INSTRUCTION_PRESETS: readonly SystemInstructionPreset[] = [
  {
    id: 'product-fidelity',
    label: '商品高保真',
    instruction: '你是顶级电商商业摄影总监。严格保留商品参考图的外观结构、材质纹理、包装配色与品牌文字，绝不篡改 Logo 或捏造多余字符；布光自然高级，接触阴影真实。',
  },
  {
    id: 'poster-typography',
    label: '海报精准排版',
    instruction: '你是资深平面视觉与字体排版设计师。画面留白克制、层次分明，严格按要求准确渲染中文和英文标题文案，避免错别字、重影或截断。',
  },
  {
    id: 'multi-ref-fusion',
    label: '多图一致融合',
    instruction: '你是专业视觉合成导演。严格遵守每张参考图的角色标注：保持人物面貌/发型一致、保持商品主体细节不变、将它们自然融合进目标场景的统一透视与光影中。',
  },
  {
    id: 'surgical-edit',
    label: '多轮局部精修',
    instruction: '这是连续精修任务。只修改本轮明确要求调整的局部区域、光线、文案或细节，严格锁定其余所有未提及的主体形态、机位、构图与质感不变。',
  },
];

export interface GeminiStudioStarterTemplate {
  id: string;
  title: string;
  tag: string;
  description: string;
  prompt: string;
  aspectRatio: GeminiAspectRatio;
  imageSize: GeminiImageSize;
  thinkingLevel: GeminiThinkingLevel;
  includeThoughts: boolean;
  googleSearch: boolean;
  systemInstruction: string;
}

export const GEMINI_STUDIO_TEMPLATES: readonly GeminiStudioStarterTemplate[] = [
  {
    id: 'hero-product',
    title: '电商高保真主图',
    tag: '1:1 · 2K · 深度精绘',
    description: '适合上传商品图，锁定材质与细节并支持后续多轮微调光影与构图',
    prompt: '将商品置于极简暖灰天然石材陈列台上，右侧柔和晨光斜射形成克制的自然投影，背景干净通透，商业大片级微距质感，细节锐利',
    aspectRatio: '1:1',
    imageSize: '2K',
    thinkingLevel: 'high',
    includeThoughts: true,
    googleSearch: false,
    systemInstruction: SYSTEM_INSTRUCTION_PRESETS[0].instruction,
  },
  {
    id: 'wide-banner',
    title: '超宽横幅 Banner',
    tag: '4:1 · 2K · 2.1 专属',
    description: '原生 4:1 超宽画幅（4128×1024），店铺首页通栏/大促头图一步到位',
    prompt: '电商首页超宽横幅视觉：画面右侧摆放高级磨砂玻璃精华瓶与水波光影折射，左侧预留大面积干净浅暖色排版留白区域，高级极简护肤品大片风格',
    aspectRatio: '4:1',
    imageSize: '2K',
    thinkingLevel: 'high',
    includeThoughts: true,
    googleSearch: false,
    systemInstruction: SYSTEM_INSTRUCTION_PRESETS[1].instruction,
  },
  {
    id: 'tall-detail',
    title: '竖版详情长海报',
    tag: '1:4 · 2K · 2.1 专属',
    description: '原生 1:4 竖版长卷画幅，适合移动端商品详情页卖点串联视觉',
    prompt: '竖版长画幅商业产品视觉海报：自上而下依次呈现顶部优雅主视觉特写、中段材质纹理剖面细节与清透水滴光泽、底部极简底座收尾，整体色调统一高级',
    aspectRatio: '1:4',
    imageSize: '2K',
    thinkingLevel: 'high',
    includeThoughts: true,
    googleSearch: false,
    systemInstruction: SYSTEM_INSTRUCTION_PRESETS[1].instruction,
  },
  {
    id: 'multi-fusion',
    title: '14 图角色/商品融合',
    tag: '3:4 · 2K · 多图一致',
    description: '上传多张带角色标注的参考图（模特 + 服装 + 商品 + 场景），原生无损融合',
    prompt: '请将参考图中的人物模特与商品自然融合到指定场景中，保持人物五官神态与商品包装细节高度一致，采用 85mm 人像商业棚拍光影与自然景深',
    aspectRatio: '3:4',
    imageSize: '2K',
    thinkingLevel: 'high',
    includeThoughts: true,
    googleSearch: false,
    systemInstruction: SYSTEM_INSTRUCTION_PRESETS[2].instruction,
  },
  {
    id: 'grounded-infographic',
    title: '联网检索信息图',
    tag: '16:9 · 2K · 联网检索',
    description: '开启 Google 联网检索 Grounding，自动查真实资料后生成准确可视化图表',
    prompt: '联网检索最新真实资料，绘制一张现代极简杂志风格的咖啡产区风味风味轮与海拔对比信息图，排版清晰工整，图文比例协调',
    aspectRatio: '16:9',
    imageSize: '2K',
    thinkingLevel: 'high',
    includeThoughts: true,
    googleSearch: true,
    systemInstruction: SYSTEM_INSTRUCTION_PRESETS[1].instruction,
  },
];
