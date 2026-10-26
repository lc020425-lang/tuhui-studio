import { cleanup, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CanvasNode } from '../src/infinite-canvas/components/canvas/canvas-node';
import { buildImageGenerationMetadata } from '../src/infinite-canvas/lib/canvas/canvas-node-factory';
import { CanvasNodeType } from '../src/infinite-canvas/types/canvas';
import { CanvasToolbar } from '../src/infinite-canvas/components/canvas/canvas-toolbar';
import { ModelPicker } from '../src/infinite-canvas/components/model-picker';
import { defaultConfig } from '../src/infinite-canvas/stores/use-config-store';
import { applyPlatformChannel, buildPlatformChannel } from '../src/infinite-canvas/services/api/platform-bridge';

describe('canvas controls inside their actual canvas section', () => {
  it('does not subtract an already external 300px sidebar from a 390px canvas', () => {
    const noop = vi.fn();
    const { container } = render(<CanvasToolbar selectedCount={0} canvasTool="pan" canUndo={false} canRedo={false}
      backgroundMode="lines" showImageInfo={false} onAddImage={noop} onAddVideo={noop} onAddAudio={noop}
      onAddText={noop} onAddConfig={noop} onAddGroup={noop} onAddExtensionNode={noop} onUndo={noop}
      onRedo={noop} onUpload={noop} onDelete={noop} onClear={noop} onCanvasToolChange={noop}
      onBackgroundModeChange={noop} onShowImageInfoChange={noop} />);
    expect(Number.parseInt((container.firstElementChild as HTMLElement).style.left)).toBeLessThanOrEqual(16);
    expect(screen.getAllByRole('button').length).toBeGreaterThan(8);
  });

  it('does not show a stale disabled model as the selected option', () => {
    cleanup();
    const config = { ...defaultConfig, ...applyPlatformChannel(defaultConfig, buildPlatformChannel([])) };
    render(<ModelPicker config={config} value="platform::disabled|old-model" onChange={vi.fn()} />);
    expect(screen.queryByText(/old-model/)).toBeNull();
    expect(screen.getByRole('combobox')).not.toHaveAttribute('title', expect.stringContaining('old-model'));
  });
});

describe('platform reference notice on the real canvas node', () => {
  it('keeps the first-reference-only notice visible on the generated node', () => {
    cleanup(); const noop = vi.fn();
    const metadata = buildImageGenerationMetadata('edit', { ...defaultConfig, model: 'platform::openai|gpt-image-1' }, 1, [
      { id: 'one', name: 'one', type: 'image/png', dataUrl: 'one', storageKey: 'image:one' },
      { id: 'two', name: 'two', type: 'image/png', dataUrl: 'two', storageKey: 'image:two' },
    ]);
    render(<CanvasNode data={{ id: 'notice', type: CanvasNodeType.Image, title: '结果', position: { x: 0, y: 0 }, width: 320, height: 320, metadata: { ...metadata, status: 'idle' } }} scale={1} isSelected={false} isRelated={false} isFocusRelated={false} isConnectionTarget={false} isConnecting={false} showPanel={false} showImageInfo={false} onMouseDown={noop} onHoverStart={noop} onHoverEnd={noop} onConnectStart={noop} onResizeStart={noop} onResize={noop} onResizeEnd={noop} onContentChange={noop} onTitleChange={noop} onContextMenu={noop} />);
    expect(screen.getByRole('status')).toHaveTextContent('平台模型当前只使用第 1 张参考图');
  });
});
