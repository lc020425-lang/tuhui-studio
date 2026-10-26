import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CanvasNodeHoverToolbar } from '../src/infinite-canvas/components/canvas/canvas-node-hover-toolbar';
import { CanvasSelectionToolbar } from '../src/infinite-canvas/components/canvas/canvas-selection-toolbar';
import { canvasThemes } from '../src/infinite-canvas/lib/canvas-theme';
import { useThemeStore } from '../src/infinite-canvas/stores/use-theme-store';
import { CanvasNodeType } from '../src/infinite-canvas/types/canvas';
const node = { id: 'one', type: CanvasNodeType.Text, title: '文本', position: { x: 100, y: 100 }, width: 200, height: 100, metadata: { content: '内容' } };
afterEach(() => { cleanup(); useThemeStore.setState({ theme: 'light' }); });
describe('canvas toolbar theme colors', () => {
  it.each(['light', 'dark'] as const)('uses %s palette for hover and selection controls', theme => {
    useThemeStore.setState({ theme });
    const noop = vi.fn();
    render(<>
      <CanvasNodeHoverToolbar node={node} viewport={{ x: 0, y: 0, k: 1 }} onKeep={noop} onLeave={noop} onInfo={noop} onDecreaseFont={noop} onIncreaseFont={noop} onToggleDialog={noop} onGenerateImage={noop} onUpload={noop} onDownload={noop} onSaveAsset={noop} onMaskEdit={noop} onCrop={noop} onSplit={noop} onUpscale={noop} onSuperResolve={noop} onAngle={noop} onViewImage={noop} onReversePrompt={noop} onRetry={noop} onToggleFreeResize={noop} onDelete={noop} />
      <CanvasSelectionToolbar nodes={[node, { ...node, id: 'two', position: { x: 350, y: 100 } }]} viewport={{ x: 0, y: 0, k: 1 }} showToolbar canGroup canUngroup onGroup={noop} onUngroup={noop} />
    </>);
    for (const name of ['节点工具条', '多选工具条']) {
      const toolbar = screen.getByRole('toolbar', { name });
      expect(toolbar).toHaveStyle({ background: canvasThemes[theme].toolbar.panel, color: canvasThemes[theme].toolbar.item, borderColor: canvasThemes[theme].toolbar.border });
      expect(toolbar.style.getPropertyValue('--canvas-toolbar-hover')).toBe(canvasThemes[theme].toolbar.itemHover);
      expect(toolbar).not.toHaveClass('bg-white');
    }
  });
});
