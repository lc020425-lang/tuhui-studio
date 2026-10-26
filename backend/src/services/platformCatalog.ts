export interface PlatformImageRules {
  slug: string;
  mainRatio: string;
  detailRatio: string;
  background: string;
  productFill: string;
  textPolicy: string;
  forbidden: string[];
  notes: string;
}

export interface OverseasPlatform {
  name: string;
  description: string;
  sortOrder: number;
  aliases: string[];
  rules: PlatformImageRules;
}

export const AGENT_PLATFORM_SLUGS = [
  'taobao', 'jd', 'douyin', 'xiaohongshu', 'pinduoduo',
  'amazon', 'shopify', 'ebay', 'etsy', 'tiktok', 'shopee',
  'temu', 'shein', 'aliexpress', 'walmart', 'lazada',
] as const;

export const OVERSEAS_PLATFORMS: OverseasPlatform[] = [
  {
    name: '亚马逊', description: 'Amazon 主图与附图规范', sortOrder: 50,
    aliases: ['amazon', '亚马逊'],
    rules: {
      slug: 'amazon', mainRatio: '1:1', detailRatio: '1:1',
      background: '主图必须是纯白背景 RGB 255,255,255',
      productFill: '商品约占画面 85%，完整、居中、清晰',
      textPolicy: '主图禁止文字、Logo、水印、边框、色块和促销贴纸',
      forbidden: ['水印', '其他平台标识', '价格', '联系方式', '未证实的销量或功效承诺', '主图道具和模特'],
      notes: '附图可以是场景、尺寸或细节，但不能冒充主图的纯白商品图。',
    },
  },
  {
    name: 'Temu', description: 'Temu 跨境主图与详情图', sortOrder: 60,
    aliases: ['temu'],
    rules: {
      slug: 'temu', mainRatio: '1:1', detailRatio: '3:4',
      background: '主图白底或干净浅色背景，商品居中',
      productFill: '商品主体清晰，约占画面 80%',
      textPolicy: '主图不放促销文案、联系方式和水印',
      forbidden: ['水印', '其他平台 Logo', '联系方式', '夸大前后对比', '未证实的医疗或功效承诺'],
      notes: '详情图可用 3:4，突出材质、尺寸和使用方式。',
    },
  },
  {
    name: 'SHEIN', description: 'SHEIN 服饰与商品图规范', sortOrder: 70,
    aliases: ['shein', 'she in'],
    rules: {
      slug: 'shein', mainRatio: '3:4', detailRatio: '3:4',
      background: '干净浅色或白底；服饰可用模特、幽灵模特或平铺',
      productFill: '服装或商品完整入镜，颜色必须与实物一致',
      textPolicy: '不覆盖价格牌、促销贴和水印',
      forbidden: ['水印', '其他品牌 Logo', '价格标签', '与实物不符的颜色或版型'],
      notes: '竖图优先，保留真实版型、面料和细节。',
    },
  },
  {
    name: 'TikTok Shop', description: 'TikTok Shop 跨境商品图', sortOrder: 80,
    aliases: ['tiktok', 'tiktok shop', 'tiktokshop'],
    rules: {
      slug: 'tiktok', mainRatio: '1:1', detailRatio: '3:4',
      background: '首图必须看清商品，背景干净；后续图可以是真实使用场景',
      productFill: '商品不被文字或贴纸挡住',
      textPolicy: '文字尽量少，且不能遮住商品',
      forbidden: ['其他平台水印', '未证实的承诺', '误导性前后对比', '联系方式'],
      notes: '首图负责识别商品，场景图负责使用感，不要做成广告海报。',
    },
  },
  {
    name: 'eBay', description: 'eBay listing 主图', sortOrder: 90,
    aliases: ['ebay'],
    rules: {
      slug: 'ebay', mainRatio: '1:1', detailRatio: '4:3',
      background: '主图白底或纯色背景',
      productFill: '只展示在售商品，建议方形高清',
      textPolicy: '主图不加边框、促销文字和水印',
      forbidden: ['边框', '促销文字', '水印', '与在售商品无关的配件'],
      notes: '附图可以补充角度和细节，主图保持商品本身。',
    },
  },
  {
    name: 'Etsy', description: 'Etsy 手工与独立商品图', sortOrder: 100,
    aliases: ['etsy'],
    rules: {
      slug: 'etsy', mainRatio: '4:3', detailRatio: '1:1',
      background: '可以是真实使用场景，但首图必须是实际在售商品',
      productFill: '商品可识别，水印不能遮住主体',
      textPolicy: '不把库存图或他人作品当作唯一主图',
      forbidden: ['遮挡主体的水印', '不是实际商品的库存图', '他人品牌标识'],
      notes: '场景只提供氛围，不能替换或改造商品本身。',
    },
  },
  {
    name: 'Shopify', description: 'Shopify / 独立站商品图', sortOrder: 110,
    aliases: ['shopify', '独立站'],
    rules: {
      slug: 'shopify', mainRatio: '1:1', detailRatio: '4:5',
      background: '不强制白底，但同一套图背景和光线要一致',
      productFill: '商品在网格缩略图里仍可识别',
      textPolicy: '主图避免大段文字和价格贴',
      forbidden: ['水印', '其他店铺 Logo', '与商品无关的促销角标'],
      notes: '详情图可用 4:5，保持同一视觉体系。',
    },
  },
  {
    name: 'Shopee', description: 'Shopee 主图规范', sortOrder: 120,
    aliases: ['shopee', '虾皮'],
    rules: {
      slug: 'shopee', mainRatio: '1:1', detailRatio: '1:1',
      background: '主图建议白底，商品居中',
      productFill: '商品约占画面 85%',
      textPolicy: '主图不加促销边框、联系方式和水印',
      forbidden: ['水印', '联系方式', '促销边框', '其他平台 Logo'],
      notes: '主图只放商品，卖点放到详情图。',
    },
  },
  {
    name: 'AliExpress', description: 'AliExpress 跨境主图', sortOrder: 130,
    aliases: ['aliexpress', '速卖通'],
    rules: {
      slug: 'aliexpress', mainRatio: '1:1', detailRatio: '3:4',
      background: '主图白底，无文字和水印',
      productFill: '商品完整、居中、方形构图',
      textPolicy: '详情图可以说明卖点，但不能写虚假参数',
      forbidden: ['主图文字', '水印', '虚假规格', '其他平台标识'],
      notes: '主图负责白底识别，详情图负责尺寸和用法。',
    },
  },
  {
    name: 'Walmart', description: 'Walmart 主图与附图', sortOrder: 140,
    aliases: ['walmart', '沃尔玛'],
    rules: {
      slug: 'walmart', mainRatio: '1:1', detailRatio: '1:1',
      background: '主图纯白，只放商品，不放道具',
      productFill: '商品清晰完整，方形高分辨率',
      textPolicy: '主图禁止文字、Logo、水印和边框',
      forbidden: ['文字', 'Logo', '水印', '边框', '主图道具', '未证实的承诺'],
      notes: '场景和生活方式只能出现在附图。',
    },
  },
  {
    name: 'Lazada', description: 'Lazada 主图规范', sortOrder: 150,
    aliases: ['lazada'],
    rules: {
      slug: 'lazada', mainRatio: '1:1', detailRatio: '1:1',
      background: '主图白底，商品居中',
      productFill: '商品约占画面 85%，主体不被裁切',
      textPolicy: '主图不加促销贴、联系方式和水印',
      forbidden: ['水印', '联系方式', '促销贴纸', '其他平台 Logo'],
      notes: '卖点和场景放在后续图，主图保持干净。',
    },
  },
];

export function findOverseasPlatform(platform: string): OverseasPlatform | undefined {
  const key = platform.trim().toLowerCase();
  if (!key) return undefined;
  return OVERSEAS_PLATFORMS.find(item => item.rules.slug === key || item.name.toLowerCase() === key || item.aliases.includes(key));
}

export function platformLabel(platform: string): string {
  return findOverseasPlatform(platform)?.name || platform;
}

export function formatPlatformRules(rules: PlatformImageRules): string {
  return [
    'Platform image rules:',
    `- Preferred main ratio: ${rules.mainRatio}`,
    `- Preferred detail ratio: ${rules.detailRatio}`,
    `- Background: ${rules.background}`,
    `- Product fill: ${rules.productFill}`,
    `- Text: ${rules.textPolicy}`,
    `- Forbidden: ${rules.forbidden.join('、')}`,
    `- Notes: ${rules.notes}`,
  ].join('\n');
}

export function platformRulesPrompt(platform: string): string {
  const item = findOverseasPlatform(platform);
  return item ? formatPlatformRules(item.rules) : '';
}

const PLATFORM_SHOT_RATIOS = ['1:1', '4:5', '3:4', '2:3', '9:16', '4:3', '3:2', '16:9'] as const;
export type PlatformShotRatio = typeof PLATFORM_SHOT_RATIOS[number];

export function platformShotRatio(platform: string, imageType: 'main' | 'detail'): PlatformShotRatio {
  const rules = findOverseasPlatform(platform)?.rules;
  const raw = imageType === 'main' ? rules?.mainRatio : rules?.detailRatio;
  if (raw && (PLATFORM_SHOT_RATIOS as readonly string[]).includes(raw)) return raw as PlatformShotRatio;
  return imageType === 'main' ? '1:1' : '9:16';
}
