import type * as ActualImageCompression from '../src/utils/imageCompression';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
const fixture = vi.hoisted(() => ({ owner: 'compress-user-a', compress: vi.fn() }));
vi.mock('../src/store', () => ({ useUserStore: (select: (value: {userId:string}) => unknown) => select({userId:fixture.owner}) }));
vi.mock('file-saver', () => ({ saveAs: vi.fn() }));
vi.mock('../src/utils/imageCompression', async original => ({ ...await original<typeof ActualImageCompression>(), compressImage: fixture.compress }));
import { ImageCompressPage } from '../src/pages/ImageCompressPage';
const originalUrl = URL;
let urlSequence = 0;
beforeEach(() => {
  fixture.owner = 'compress-user-a'; localStorage.clear(); vi.clearAllMocks();
  vi.stubGlobal('URL', class extends originalUrl { static createObjectURL() { return 'blob:compression-' + (++urlSequence); } static revokeObjectURL() {} });
  fixture.compress.mockImplementation(async (file: File, options: {format:string}) => { const format=options.format==='auto'?'image/webp':options.format; const extension=({'image/jpeg':'jpg','image/png':'png','image/webp':'webp'} as Record<string,string>)[format]; return {blob:new Blob(['compressed'],{type:format}),name:file.name.replace(/\.png$/, '-compressed.'+extension),width:64,height:64,originalWidth:64,originalHeight:64,keptOriginal:false}; });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });
const add = (name: string) => fireEvent.change(screen.getByLabelText('选择压缩图片'),{target:{files:[new File(['original-image'],name,{type:'image/png'})]}});

describe('compression settings between batches', () => {
  it('accepts files when randomUUID is unavailable on an HTTP origin', async () => {
    const getRandomValues = crypto.getRandomValues.bind(crypto);
    vi.stubGlobal('crypto', { getRandomValues });
    render(<ImageCompressPage/>);
    fireEvent.change(screen.getByLabelText('输出格式'), { target: { value: 'image/jpeg' } });
    add('http.png'); fireEvent.click(screen.getByRole('button', { name: '开始压缩' }));
    expect(await screen.findByRole('link', { name: '下载 http-compressed.jpg' })).toBeInTheDocument();
  });
  it('offers PNG explicitly without pretending its quality is adjustable', async () => {
    render(<ImageCompressPage/>);
    fireEvent.change(screen.getByLabelText('图片质量'),{target:{value:'65'}});
    fireEvent.change(screen.getByLabelText('输出格式'),{target:{value:'image/png'}});
    expect(screen.getByLabelText('图片质量')).toBeDisabled();
    add('transparent.png');fireEvent.click(screen.getByRole('button',{name:'开始压缩'}));
    await screen.findByRole('link',{name:'下载 transparent-compressed.png'});
    expect(fixture.compress).toHaveBeenLastCalledWith(expect.any(File),{quality:65,maxEdge:0,format:'image/png'});
    fireEvent.change(screen.getByLabelText('输出格式'),{target:{value:'image/jpeg'}});
    expect(screen.getByLabelText('图片质量')).toBeEnabled();expect(screen.getByLabelText('图片质量')).toHaveValue('65');
  });
  it('still compresses when the browser denies preference storage', async () => {
    const read=vi.spyOn(Storage.prototype,'getItem').mockImplementation(()=>{throw new Error('Storage unavailable');});
    const write=vi.spyOn(Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('Storage unavailable');});
    try {
      render(<ImageCompressPage/>);fireEvent.change(screen.getByLabelText('输出格式'),{target:{value:'image/jpeg'}});
      add('private.png');fireEvent.click(screen.getByRole('button',{name:'开始压缩'}));await screen.findByRole('link',{name:'下载 private-compressed.jpg'});
      expect(screen.getByLabelText('输出格式')).toHaveValue('image/jpeg');
    } finally {read.mockRestore();write.mockRestore();}
  });
  it('restores the selected format, quality and size after the page remounts', async () => {
    const first=render(<ImageCompressPage/>);
    fireEvent.change(screen.getByLabelText('输出格式'),{target:{value:'image/jpeg'}});
    fireEvent.change(screen.getByLabelText('图片质量'),{target:{value:'65'}});
    fireEvent.change(screen.getByLabelText('最长边'),{target:{value:'1280'}});
    add('first.png');fireEvent.click(screen.getByRole('button',{name:'开始压缩'}));
    await screen.findByRole('link',{name:'下载 first-compressed.jpg'});
    first.unmount();render(<ImageCompressPage/>);
    expect(screen.getByLabelText('输出格式')).toHaveValue('image/jpeg');
    expect(screen.getByLabelText('图片质量')).toHaveValue('65');
    expect(screen.getByLabelText('最长边')).toHaveValue('1280');
    add('next.png');fireEvent.click(screen.getByRole('button',{name:'开始压缩'}));
    await waitFor(()=>expect(fixture.compress).toHaveBeenLastCalledWith(expect.any(File),{quality:65,maxEdge:1280,format:'image/jpeg'}));
  });
  it('keeps options after a completed batch is cleared and another is compressed', async () => {
    render(<ImageCompressPage/>);fireEvent.change(screen.getByLabelText('输出格式'),{target:{value:'image/webp'}});
    add('one.png');fireEvent.click(screen.getByRole('button',{name:'开始压缩'}));await screen.findByRole('link',{name:'下载 one-compressed.webp'});
    fireEvent.click(screen.getByRole('button',{name:'清空列表'}));expect(screen.getByLabelText('输出格式')).toHaveValue('image/webp');
    add('two.png');fireEvent.click(screen.getByRole('button',{name:'开始压缩'}));await screen.findByRole('link',{name:'下载 two-compressed.webp'});
    expect(screen.getByLabelText('输出格式')).toHaveValue('image/webp');
  });
  it('restores each account’s own options when switching accounts', () => {
    const view=render(<ImageCompressPage/>);fireEvent.change(screen.getByLabelText('输出格式'),{target:{value:'image/jpeg'}});
    fixture.owner='compress-user-b';view.rerender(<ImageCompressPage/>);expect(screen.getByLabelText('输出格式')).toHaveValue('auto');
    fireEvent.change(screen.getByLabelText('输出格式'),{target:{value:'image/webp'}});
    fixture.owner='compress-user-a';view.rerender(<ImageCompressPage/>);expect(screen.getByLabelText('输出格式')).toHaveValue('image/jpeg');
  });
});
