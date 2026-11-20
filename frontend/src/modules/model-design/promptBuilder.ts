import { MODEL_STYLE_PRESETS, type ModelRecipe, type RecipeSlotRef } from './types';

export function activeCostumeView(slot: RecipeSlotRef) {
  if (!slot.views?.length) return null;
  return slot.views.find(v => v.id === slot.selectedViewId) || slot.views[0];
}

export function activeSlotImageUrl(slot: RecipeSlotRef): string {
  if (slot.dataUrl) return slot.dataUrl;
  if (slot.hasDepth && slot.useDepth && slot.depthImageUrl) return slot.depthImageUrl;
  const view = activeCostumeView(slot);
  if (view) return view.imageUrl;
  return slot.imageUrl;
}

export function activeSlotThumbUrl(slot: RecipeSlotRef): string {
  if (slot.dataUrl) return slot.dataUrl;
  if (slot.hasDepth && slot.useDepth && (slot.depthThumbUrl || slot.depthImageUrl)) {
    return slot.depthThumbUrl || slot.depthImageUrl || slot.thumbUrl;
  }
  const view = activeCostumeView(slot);
  if (view) return view.thumbUrl || view.imageUrl;
  return slot.thumbUrl || slot.imageUrl;
}

export function activeSlotExternalRef(slot: RecipeSlotRef): string {
  if (slot.source !== 'external') return '';
  if (slot.hasDepth && slot.useDepth && slot.rawDepthRef) return slot.rawDepthRef;
  const view = activeCostumeView(slot);
  if (view?.rawImageRef) return view.rawImageRef;
  return slot.rawImageRef || '';
}

export function recipeSlotCount(recipe: ModelRecipe): number {
  return Number(Boolean(recipe.portrait))
    + Number(Boolean(recipe.costume))
    + Number(Boolean(recipe.pose))
    + recipe.extras.length;
}

export function buildRecipeSummary(recipe: ModelRecipe): string {
  const parts: string[] = [];
  if (recipe.portrait) parts.push(`人像:${recipe.portrait.name}`);
  if (recipe.costume) parts.push(`服装:${recipe.costume.name}`);
  if (recipe.pose) parts.push(`姿势:${recipe.pose.name}${recipe.pose.useDepth ? '(深度图)' : ''}`);
  if (recipe.extras.length) parts.push(`附加/商品×${recipe.extras.length}`);
  return parts.join(' · ') || '自定义模特设计';
}

export function buildModelDesignPrompt(options: {
  recipe: ModelRecipe;
  stylePresetId: string;
  customNote: string;
  sendStitchedSheet: boolean;
}): string {
  const { recipe, stylePresetId, customNote, sendStitchedSheet } = options;
  const preset = MODEL_STYLE_PRESETS.find(item => item.id === stylePresetId);
  const lines: string[] = [];

  if (sendStitchedSheet) {
    lines.push('请严格参考所提供的拼合设定图（含编号标注）进行高精度单人/主体商业摄影合成，最终只输出一张完整自然的成品画面，不要保留拼图边框、分栏或任何文字水印。');
  } else {
    lines.push('请综合参考以下编号参考图，生成一张完整自然的单画面成品图，保持画面连贯统一，不要出现拼图边框或参考图标签文字。');
  }

  let index = 1;
  if (recipe.portrait) {
    const refLabel = sendStitchedSheet ? `参考图「图${index}·人像」` : `图${index}`;
    const desc = recipe.portrait.promptHint ? `（特征参考：${recipe.portrait.promptHint}）` : '';
    lines.push(`- ${refLabel} 为模特人像参考：高度还原该人物的面部五官、气质神态、发长与发型${desc}。`);
    index += 1;
  }

  if (recipe.costume) {
    const refLabel = sendStitchedSheet ? `参考图「图${index}·服装」` : `图${index}`;
    const view = activeCostumeView(recipe.costume);
    const viewNote = view ? `，视角参考「${view.label}」` : '';
    const desc = recipe.costume.promptHint ? `（穿搭细节：${recipe.costume.promptHint}）` : '';
    lines.push(`- ${refLabel} 为服装穿搭参考：让模特身着这套服装，准确还原版型剪裁、面料质感、配色与配饰细节${viewNote}${desc}。`);
    index += 1;
  }

  if (recipe.pose) {
    const refLabel = sendStitchedSheet ? `参考图「图${index}·姿势」` : `图${index}`;
    const depthNote = recipe.pose.hasDepth && recipe.pose.useDepth
      ? '（深度图 Depth 空间轮廓约束：严格遵循其远近景深、肢体遮挡与三维透视，忽略灰阶材质，还原真实人体质感）'
      : '（素体姿势结构参考：仅学习动作姿态、镜头机位与身体比例，不要保留白模灰白材质）';
    const desc = recipe.pose.promptHint ? `，姿态要点：${recipe.pose.promptHint}` : '';
    lines.push(`- ${refLabel} 为动作与构图姿势参考：严格对齐人物肢体动作、重心、镜头角度与构图比例${depthNote}${desc}。`);
    index += 1;
  }

  for (const extra of recipe.extras) {
    const refLabel = sendStitchedSheet ? `参考图「图${index}·商品/附加」` : `图${index}`;
    const desc = extra.promptHint?.trim() || extra.name || '商品/场景参考';
    lines.push(`- ${refLabel} 为商品/附加参考（${desc}）：自然融入模特手持、穿戴或场景互动中，精准保持商品外观造型、结构与色彩还原。`);
    index += 1;
  }

  if (preset?.prompt) {
    lines.push(`\n画面风格与品质要求：${preset.prompt}`);
  }

  if (customNote.trim()) {
    lines.push(`\n补充细节要求：${customNote.trim()}`);
  }

  return lines.join('\n').slice(0, 3950);
}
