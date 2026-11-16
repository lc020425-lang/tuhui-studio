import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>({getLogs:vi.fn(),deleteImage:vi.fn(),deleteVideo:vi.fn()}));
vi.mock('../src/api',()=>({...mocks,getPaidImageReviews:async()=>({items:[],enabled:false})}));
vi.mock('react-hot-toast',()=>({default:{success:vi.fn()}}));
import { LogsTab } from '../src/components/admin/LogsTab';
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.clearAllMocks()});
describe('permanent work deletion requires explicit confirmation',()=>{
  it('admin log never preloads remote-only videos or claims them playable',async()=>{
    mocks.getLogs.mockResolvedValue({items:[{id:'remote-video',kind:'video',videoUrl:'https://remote.invalid/private',mediaState:'needs_review',reviewRequired:true,prompt:'fixture',provider:'test',status:'completed',createdAt:'2026-11-01',duration:0}],page:1,total:1,totalPages:1});
    render(<LogsTab active/>);await screen.findByText('原片待核对');expect(document.querySelector('video')).toBeNull();expect(screen.queryByText('已完成')).not.toBeInTheDocument();
  });
  it('cancelling never sends deletion; confirming explicitly names affected files',async()=>{
    mocks.getLogs.mockResolvedValue({items:[{id:'fixture',kind:'image',prompt:'fixture',provider:'test',status:'completed',username:'fixture-user',createdAt:'2026-11-01',duration:0}],page:1,total:1,totalPages:1});
    mocks.deleteImage.mockResolvedValue({success:true});
    const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
    render(<LogsTab active/>);
    const button=await screen.findByRole('button',{name:'删除图片作品（永久删除） fixture'});
    fireEvent.click(button);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('原文件和作品记录都会删除'));
    expect(mocks.deleteImage).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);fireEvent.click(button);
    await waitFor(()=>expect(mocks.deleteImage).toHaveBeenCalledExactlyOnceWith('fixture'));
  });
});
