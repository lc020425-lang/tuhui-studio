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
});
