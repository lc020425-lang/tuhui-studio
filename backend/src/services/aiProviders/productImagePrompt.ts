export function buildProductFirstImagePrompt(productInfo: string): string {
  const normalized = productInfo.trim();
  if (!normalized) throw new Error('Product information prompt must not be empty');

  return `你正在生成一张电商产品展示图。

【最高优先级：产品信息】
以下产品信息定义本次生成的唯一商品主体。产品名称、品类、外观、材质、颜色、结构、规格、图案、包装、文字、品牌标识和卖点，必须严格以产品信息为准；当产品信息与参考图冲突时，必须以产品信息为准。

【参考图的使用范围】
参考图仅用于借鉴拍摄机位、构图、光线、背景氛围和整体画面风格。不要复制、重绘或沿用参考图中的产品本体、品牌、文字、标识、包装、型号、颜色、尺寸或图案；不要根据参考图补充或修改产品属性。

【产品信息】
${normalized}

生成一张清晰、真实、符合上述产品信息的产品图。`;
}
