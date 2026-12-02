import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImageCompareModal } from '../src/components/common/ImageCompareModal';

afterEach(() => {
  cleanup();
});

describe('ImageCompareModal (chatgpt2api StudioImageCompareModal parity)', () => {
  it('supports slider comparison, keyboard position adjustment, and side-by-side mode switching', () => {
    const onClose = vi.fn();
    const onDownload = vi.fn();
    render(
      <ImageCompareModal
        open={true}
        beforeUrl="data:image/png;base64,YmVmb3Jl"
        afterUrl="data:image/png;base64,YWZ0ZXI="
        beforeLabel="参考原图"
        afterLabel="生成新图"
        title="效果对比"
        subtitle="测试对比"
        onClose={onClose}
        onDownloadAfter={onDownload}
      />,
    );

    const slider = screen.getByRole('slider', { name: '对比位置' });
    expect(slider).toHaveAttribute('aria-valuenow', '50');

    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider).toHaveAttribute('aria-valuenow', '55');

    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(slider).toHaveAttribute('aria-valuenow', '50');

    fireEvent.click(screen.getByRole('button', { name: '并排对比' }));
    expect(screen.queryByRole('slider', { name: '对比位置' })).toBeNull();
    expect(screen.getAllByAltText('参考原图')).toHaveLength(1);
    expect(screen.getAllByAltText('生成新图')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: '下载新图' }));
    expect(onDownload).toHaveBeenCalledOnce();
  });

  it('centers and contains the beforeUrl overlay so differing before/after ratios never top-pin or bottom-clip', () => {
    render(
      <ImageCompareModal
        open={true}
        beforeUrl="data:image/png;base64,YmVmb3Jl"
        afterUrl="data:image/png;base64,YWZ0ZXI="
        beforeLabel="原图"
        afterLabel="新图"
        onClose={vi.fn()}
      />,
    );

    const beforeImg = screen.getByAltText('原图');
    const afterImg = screen.getByAltText('新图');
    const overlayWrapper = beforeImg.parentElement!;

    expect(overlayWrapper).toHaveClass('flex', 'items-center', 'justify-center');
    expect(beforeImg).toHaveClass('h-full', 'w-full', 'object-contain');

    Object.defineProperty(beforeImg, 'naturalWidth', { value: 1024, configurable: true });
    Object.defineProperty(beforeImg, 'naturalHeight', { value: 1024, configurable: true });
    Object.defineProperty(afterImg, 'naturalWidth', { value: 1536, configurable: true });
    Object.defineProperty(afterImg, 'naturalHeight', { value: 2048, configurable: true });
    fireEvent.load(beforeImg);
    fireEvent.load(afterImg);

    expect(screen.getByText(/原图与新图比例不同/)).toBeInTheDocument();
  });
});
