import { activeSlotImageUrl } from './promptBuilder';
import type { ModelRecipe } from './types';

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('参考图加载失败，无法合成拼图'));
    img.src = src;
  });
}

export async function stitchModelRecipeCanvas(recipe: ModelRecipe): Promise<string> {
  const entries: Array<{ tag: string; sub: string; src: string }> = [];
  let idx = 1;

  if (recipe.portrait) {
    entries.push({
      tag: `图${idx++} · 人像`,
      sub: recipe.portrait.name,
      src: activeSlotImageUrl(recipe.portrait),
    });
  }
  if (recipe.costume) {
    entries.push({
      tag: `图${idx++} · 服装`,
      sub: recipe.costume.name,
      src: activeSlotImageUrl(recipe.costume),
    });
  }
  if (recipe.pose) {
    entries.push({
      tag: `图${idx++} · 姿势${recipe.pose.useDepth ? ' (DEPTH)' : ''}`,
      sub: recipe.pose.subtitle ? `${recipe.pose.name} · ${recipe.pose.subtitle}` : recipe.pose.name,
      src: activeSlotImageUrl(recipe.pose),
    });
  }
  for (const extra of recipe.extras) {
    entries.push({
      tag: `图${idx++} · 商品/附加`,
      sub: extra.name || '附加参考图',
      src: activeSlotImageUrl(extra),
    });
  }

  if (!entries.length) {
    throw new Error('请至少选择或上传 1 张参考图');
  }

  const images = await Promise.all(entries.map(item => loadImage(item.src)));
  const cardW = 480;
  const cardH = 640;
  const pad = 22;
  const headH = 64;
  const cols = Math.min(entries.length, 4);
  const rows = Math.ceil(entries.length / cols);

  const canvas = document.createElement('canvas');
  canvas.width = cols * cardW + (cols + 1) * pad;
  canvas.height = rows * (cardH + headH) + (rows + 1) * pad;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('浏览器不支持 Canvas 拼图');

  ctx.fillStyle = '#0f1218';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  images.forEach((img, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (cardW + pad);
    const y = pad + row * (cardH + headH + pad);

    ctx.fillStyle = '#1b1f29';
    ctx.fillRect(x, y, cardW, cardH + headH);

    ctx.fillStyle = '#f3f4f7';
    ctx.fillRect(x, y + headH, cardW, cardH);

    const scale = Math.min(cardW / img.width, cardH / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(img, x + (cardW - dw) / 2, y + headH + (cardH - dh) / 2, dw, dh);

    ctx.fillStyle = '#9bb2ff';
    ctx.font = '600 13px "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText(entries[i].tag, x + 16, y + 25);

    ctx.fillStyle = '#f4f6fb';
    ctx.font = '600 15px "Segoe UI", "PingFang SC", sans-serif';
    ctx.fillText(entries[i].sub.slice(0, 26), x + 16, y + 49);
  });

  return canvas.toDataURL('image/jpeg', 0.92);
}
