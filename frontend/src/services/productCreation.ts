export const PRODUCT_CREATION_MODES = [
  { id: 'hero', label: '白底主图', description: '干净背景，完整呈现商品外观。', constraint: '制作电商白底主图：纯白背景，主体完整清晰，保留真实外观、材质、颜色与标识，柔和布光，不添加无关装饰。' },
  { id: 'scene', label: '场景展示', description: '把商品放进真实的使用场景，突出用途和氛围。', constraint: '制作商品场景展示图：使用自然可信的生活场景，商品是画面主体，保留真实外观与比例。' },
  { id: 'detail', label: '细节特写', description: '聚焦材质、工艺和结构，展示真实细节。', constraint: '制作商品细节特写：聚焦真实材质、工艺与结构，细节来自商品本身，不虚构部件、功能或认证。' },
  { id: 'selling', label: '卖点展示', description: '一张图讲清一个卖点，让商品价值更直观。', constraint: '制作商品卖点展示图：只呈现用户提供的真实卖点，构图清晰，预留文案区域，不虚构参数、功效和认证。' },
  { id: 'poster', label: '营销海报', description: '突出活动主视觉，为标题与利益点预留空间。', constraint: '制作商品营销海报：层级清晰，主视觉突出，保留准确商品外观；只使用用户提供的文案，未提供时预留文字空间。' },
  { id: 'free', label: '自由创作', description: '按自己的想法创作，自由描述画面与风格。', constraint: '' },
] as const;
export type ProductCreationMode = typeof PRODUCT_CREATION_MODES[number]['id'];

export function productCreationPrompt(prompt: string, mode: ProductCreationMode, productName = ''): string {
  const requirement = PRODUCT_CREATION_MODES.find(item => item.id === mode)?.constraint || '';
  return [prompt.trim(), productName.trim() ? '商品名称 / SKU：' + productName.trim() : '', requirement].filter(Boolean).join('\n\n');
}
