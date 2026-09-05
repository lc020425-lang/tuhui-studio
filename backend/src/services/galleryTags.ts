export const OTHER_GALLERY_TAG = 'other';

export const GALLERY_TAG_OPTIONS = [
  { value: 'apparel', label: '服装配饰' },
  { value: 'beauty', label: '美妆个护' },
  { value: 'home', label: '家居生活' },
  { value: 'food', label: '食品保健' },
  { value: 'digital', label: '数码3C' },
  { value: 'mom-baby', label: '母婴亲子' },
  { value: 'pet', label: '宠物用品' },
  { value: 'sports', label: '运动户外' },
  { value: OTHER_GALLERY_TAG, label: '其他' },
] as const;

export type GalleryTagValue = typeof GALLERY_TAG_OPTIONS[number]['value'];

const TAG_ALIASES: Record<string, GalleryTagValue> = {
  apparel: 'apparel',
  clothing: 'apparel',
  服装: 'apparel',
  服装配饰: 'apparel',
  服饰: 'apparel',
  鞋靴: 'apparel',
  包包: 'apparel',
  配饰: 'apparel',
  beauty: 'beauty',
  美妆: 'beauty',
  美妆个护: 'beauty',
  护肤: 'beauty',
  个护: 'beauty',
  home: 'home',
  家居: 'home',
  家居生活: 'home',
  家纺: 'home',
  厨房: 'home',
  food: 'food',
  食品: 'food',
  食品保健: 'food',
  零食: 'food',
  保健: 'food',
  digital: 'digital',
  数码: 'digital',
  数码3c: 'digital',
  '3c': 'digital',
  电子: 'digital',
  'mom-baby': 'mom-baby',
  母婴: 'mom-baby',
  母婴亲子: 'mom-baby',
  亲子: 'mom-baby',
  pet: 'pet',
  宠物: 'pet',
  宠物用品: 'pet',
  sports: 'sports',
  运动: 'sports',
  运动户外: 'sports',
  户外: 'sports',
  other: OTHER_GALLERY_TAG,
  其他: OTHER_GALLERY_TAG,
};

const CATEGORY_KEYWORDS: Array<{ value: GalleryTagValue; keywords: string[] }> = [
  { value: 'apparel', keywords: ['服装', '服饰', '衣服', '连衣裙', 'T恤', '外套', '鞋', '靴', '包', '配饰', '围巾', '帽子'] },
  { value: 'beauty', keywords: ['美妆', '护肤', '口红', '面膜', '精华', '个护', '洗发', '香水'] },
  { value: 'home', keywords: ['家居', '家纺', '沙发', '床品', '厨房', '收纳', '灯具', '桌'] },
  { value: 'food', keywords: ['食品', '零食', '保健', '茶叶', '咖啡', '饮料', '坚果'] },
  { value: 'digital', keywords: ['数码', '耳机', '手机', '电脑', '键盘', '相机', '充电器', '3C'] },
  { value: 'mom-baby', keywords: ['母婴', '亲子', '婴儿', '儿童', '奶瓶', '纸尿裤'] },
  { value: 'pet', keywords: ['宠物', '猫', '狗', '猫粮', '狗粮'] },
  { value: 'sports', keywords: ['运动', '户外', '健身', '瑜伽', '跑步', '登山'] },
];

function lookupAlias(value: string): GalleryTagValue | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return TAG_ALIASES[trimmed.toLowerCase()] || TAG_ALIASES[trimmed];
}

export function inferGalleryTagFromText(...parts: Array<string | undefined | null>): GalleryTagValue {
  const text = parts.filter(Boolean).join(' ');
  if (!text.trim()) return OTHER_GALLERY_TAG;
  const alias = lookupAlias(text);
  if (alias) return alias;
  for (const category of CATEGORY_KEYWORDS) {
    if (category.keywords.some(keyword => text.includes(keyword))) return category.value;
  }
  return OTHER_GALLERY_TAG;
}

export function normalizeGalleryTag(
  value: string | undefined | null,
  fallbackText?: string,
): GalleryTagValue {
  return lookupAlias(value || '') || inferGalleryTagFromText(fallbackText, value);
}

export function galleryTagLabel(value: string | undefined | null, fallbackText?: string): string {
  const normalized = normalizeGalleryTag(value, fallbackText);
  return GALLERY_TAG_OPTIONS.find(option => option.value === normalized)?.label || '其他';
}

export function parseGalleryTagFilter(value: unknown): GalleryTagValue | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const trimmed = value.trim();
  if (trimmed === '全部' || trimmed.toLowerCase() === 'all' || trimmed === 'mine') return undefined;
  return normalizeGalleryTag(trimmed);
}
