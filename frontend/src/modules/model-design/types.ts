export type ModelAssetKind = 'portrait' | 'costume' | 'pose' | 'product';
export type ModelAssetScope = 'team' | 'private';
export type ExternalLibraryMode = 'local' | 'remote' | 'disabled';

export interface FacetOption {
  value: string;
  count: number;
}

export interface ModelDesignStatus {
  external: {
    mode: ExternalLibraryMode;
    enabled: boolean;
    sourceUrl: string;
    localMounted: boolean;
    error: string;
    counts: {
      poses: number;
      costumes: number;
      portraits: number;
    };
  };
  team: {
    counts: Record<ModelAssetKind, number>;
  };
}

export interface ModelAssetItem {
  id: string;
  userId: string;
  ownerName: string;
  isMine: boolean;
  kind: ModelAssetKind;
  name: string;
  category: string;
  subCategory: string;
  tags: string[];
  promptHint: string;
  thumbUrl: string;
  imageUrl: string;
  depthUrl: string;
  hasDepth: boolean;
  width: number;
  height: number;
  sizeBytes: number;
  scope: ModelAssetScope;
  isNsfw: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PoseCatalogItem {
  id: string;
  source: 'external' | 'team';
  assetId?: string;
  ownerName?: string;
  isMine?: boolean;
  scope?: ModelAssetScope;
  system: string;
  poseNumber: string;
  category: string;
  name: string;
  angle: string;
  promptHint: string;
  isNsfw: boolean;
  hasDepth: boolean;
  thumbUrl: string;
  imageUrl: string;
  depthThumbUrl: string;
  depthImageUrl: string;
  rawImageRef: string;
  rawDepthRef: string;
}

export interface PoseCatalogGroup {
  key: string;
  source: 'external' | 'team';
  system: string;
  poseNumber: string;
  category: string;
  name: string;
  isNsfw: boolean;
  variants: PoseCatalogItem[];
}

export interface CostumeViewOption {
  id: string;
  label: string;
  thumbUrl: string;
  imageUrl: string;
  rawImageRef: string;
}

export interface CostumeCatalogItem {
  id: string;
  source: 'external' | 'team';
  catalogSource: 'team' | 'gia' | 'shisei' | 'gia-anime' | 'charadb';
  assetId?: string;
  ownerName?: string;
  isMine?: boolean;
  scope?: ModelAssetScope;
  primaryCategory: '现实' | '二次元';
  category: string;
  name: string;
  tags: string[];
  promptHint: string;
  isNsfw: boolean;
  thumbUrl: string;
  imageUrl: string;
  rawImageRef: string;
  views?: CostumeViewOption[];
}

export interface PortraitCatalogItem {
  id: string;
  source: 'external' | 'team';
  assetId?: string;
  ownerName?: string;
  isMine?: boolean;
  scope?: ModelAssetScope;
  zone: string;
  hairLength: string;
  hairstyle: string;
  title: string;
  promptHint: string;
  featured: boolean;
  popular: boolean;
  isNsfw: boolean;
  width: number;
  height: number;
  thumbUrl: string;
  imageUrl: string;
  rawImageRef: string;
}

export interface RecipeSlotRef {
  id: string;
  source: 'external' | 'team' | 'upload';
  assetId?: string;
  name: string;
  subtitle: string;
  promptHint: string;
  thumbUrl: string;
  imageUrl: string;
  rawImageRef?: string;
  /** Pose-specific depth map toggle */
  hasDepth?: boolean;
  useDepth?: boolean;
  depthThumbUrl?: string;
  depthImageUrl?: string;
  rawDepthRef?: string;
  /** Costume multi-view selector (e.g. Shisei) */
  views?: CostumeViewOption[];
  selectedViewId?: string;
  /** Inline base64 dataUrl when uploaded directly in studio */
  dataUrl?: string;
}

export interface ModelRecipe {
  portrait: RecipeSlotRef | null;
  costume: RecipeSlotRef | null;
  pose: RecipeSlotRef | null;
  extras: RecipeSlotRef[];
}

export interface StylePreset {
  id: string;
  label: string;
  group: 'ecommerce' | 'editorial' | 'stylized';
  prompt: string;
}

export const MODEL_STYLE_PRESETS: readonly StylePreset[] = [
  {
    id: 'ecommerce_studio',
    label: '电商棚拍商业主图',
    group: 'ecommerce',
    prompt: '高端电商棚拍商业摄影，柔光箱立体布光，干净纯色或浅灰高级无缝摄影棚背景，主体居中清晰，织物材质与商品细节锐利还原，真实肌肤纹理，商业级色彩准确度，8K 超清。',
  },
  {
    id: 'ecommerce_lifestyle',
    label: '小红书自然生活种草',
    group: 'ecommerce',
    prompt: '自然生活场景实拍种草风，清晨窗边柔和自然光，真实高级日常空间氛围，浅景深构图，人物状态松弛自然，突出穿搭与手持商品细节，温暖通透质感。',
  },
  {
    id: 'realistic',
    label: '写实人像写真',
    group: 'editorial',
    prompt: '写实商业摄影级质感，85mm 人像定焦镜头，自然柔和光影，真实肌肤纹理与发丝细节，高质感布料垂坠感，8K 高清画质。',
  },
  {
    id: 'fashion',
    label: '日韩杂志画报',
    group: 'editorial',
    prompt: '日韩时尚穿搭杂志画报风格，干净极简摄影棚背景，高级低饱和色调，突出模特气质、比例与服装剪裁。',
  },
  {
    id: 'film',
    label: '复古胶片街拍',
    group: 'editorial',
    prompt: '35mm 富士胶片摄影质感，细微胶片颗粒，柔和复古暖调，自然城市街拍光影与电影呼吸感。',
  },
  {
    id: 'concept_sheet',
    label: '纯白底模特设定图',
    group: 'ecommerce',
    prompt: '纯白干净无影棚背景，完整清晰展示全身比例、服装版型、材质褶皱与配色细节，适合电商白底图或角色设定参考。',
  },
  {
    id: 'semi_real',
    label: '2.5D 半写实原画',
    group: 'stylized',
    prompt: '2.5D 半写实高精度角色原画，唯美厚涂光影，精致五官与华丽布料金属质感。',
  },
  {
    id: 'anime',
    label: '日系二次元插画',
    group: 'stylized',
    prompt: '日系精致二次元插画风格，细腻赛璐璐与厚涂光影过渡，动漫角色立绘质感，色彩通透干净。',
  },
  {
    id: 'cel_anime',
    label: '动画电影光影',
    group: 'stylized',
    prompt: '动画电影级画面质感，清澈高饱和光影，细腻体积光与发丝高光，干净唯美的动漫色彩。',
  },
  {
    id: 'manga',
    label: '日式黑白漫画网点',
    group: 'stylized',
    prompt: '日本黑白漫画原稿风格，利落精准的 G 笔线稿，细腻漫画网点纸阴影与层次对比。',
  },
  {
    id: 'render3d',
    label: '3D 次世代渲染',
    group: 'stylized',
    prompt: 'Unreal Engine 5 / Octane Render 次世代 3D 角色渲染，细腻次表面散射肌肤材质，电影级布光。',
  },
  {
    id: 'chibi_box',
    label: '3D 潮玩手办质感',
    group: 'stylized',
    prompt: '高品质 PVC 涂装完成品手办质感，柔和摄影棚柔光箱布光，精致材质高光与微距景深。',
  },
  {
    id: 'cyberpunk',
    label: '赛博朋克霓虹',
    group: 'stylized',
    prompt: '赛博朋克科幻视觉风格，雨夜霓虹冷暖双色轮廓光，未来感材质反光与电影级氛围。',
  },
  {
    id: 'none',
    label: '无预设（完全跟随参考图）',
    group: 'editorial',
    prompt: '',
  },
];

export const COSTUME_SOURCE_LABELS: Record<string, string> = {
  team: '团队自有',
  gia: 'ギア · 写实',
  shisei: 'Shisei · 中国历代',
  'gia-anime': 'ギア · 动漫',
  charadb: 'CharaDB · 二次元',
};

export const ASSET_KIND_LABELS: Record<ModelAssetKind, string> = {
  portrait: '模特人像',
  costume: '服装样衣',
  pose: '动作姿势',
  product: '商品道具',
};

export interface StudioResultSlot {
  id: string;
  idempotencyKey: string;
  status: 'pending' | 'running' | 'completed' | 'failed';
  imageUrl: string;
  thumbnailUrl?: string;
  error?: string;
  duration?: number;
  expectedMs?: number;
  phase?: 'request' | 'generate' | 'download' | null;
  phaseStartedAt?: number | null;
  requestedRatio?: string;
  width?: number | null;
  height?: number | null;
  requestedWidth?: number | null;
  requestedHeight?: number | null;
  cropped?: boolean;
  upscaled?: boolean;
  kept?: boolean;
  savedToLibrary?: boolean;
  prompt: string;
  provider: string;
  model: string;
  recipeSummary: string;
  createdAt: number;
}
