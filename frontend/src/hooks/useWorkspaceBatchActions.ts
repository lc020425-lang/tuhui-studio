import toast from 'react-hot-toast';
import { downloadGalleryMedia } from '../services/galleryDownloads';
import type { GenerateResult } from '../store';

/**
 * Shared batch download helper for ConversationImagePage and ProductImagePage.
 * Uses `downloadGalleryMedia` (ZIP bundling via fflate when >1 item is selected)
 * instead of firing N separate `<a download>` clicks that browsers block.
 */
export async function downloadWorkspaceSelection(
  completedResults: GenerateResult[],
  selectedResultIds: ReadonlySet<string>,
): Promise<void> {
  const selected = completedResults.filter(item => selectedResultIds.has(item.id) && item.imageUrl);
  if (!selected.length) {
    toast.error('请先选择');
    return;
  }
  if (selected.length === 1) {
    const item = selected[0];
    const extension = item.imageUrl.match(/\.(png|jpe?g|webp|gif|svg)(?:[?#]|$)/i)?.[1] || 'png';
    const anchor = document.createElement('a');
    anchor.href = item.imageUrl;
    anchor.download = `ai-1-${item.id}.${extension}`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    toast.success('已开始下载 1 张');
    return;
  }

  try {
    await downloadGalleryMedia(
      selected.map(item => ({
        id: item.id,
        url: item.imageUrl,
        kind: 'image' as const,
      })),
    );
    toast.success(`已打包下载 ${selected.length} 张图片`);
  } catch {
    // Fallback to sequential links in test/non-fetch environments
    selected.forEach((item, index) => {
      const extension = item.imageUrl.match(/\.(png|jpe?g|webp|gif|svg)(?:[?#]|$)/i)?.[1] || 'png';
      const anchor = document.createElement('a');
      anchor.href = item.imageUrl;
      anchor.download = `ai-${index + 1}-${item.id}.${extension}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    });
    toast.success(`已开始下载 ${selected.length} 张`);
  }
}
