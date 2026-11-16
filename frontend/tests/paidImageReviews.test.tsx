import { render,screen,fireEvent,waitFor,cleanup } from '@testing-library/react';
import { afterEach,describe,it,expect,vi } from 'vitest';
const api=vi.hoisted(()=>({list:vi.fn(),resolve:vi.fn()}));
vi.mock('../src/api',()=>({getPaidImageReviews:api.list,resolvePaidImageReview:api.resolve}));
vi.mock('react-hot-toast',()=>({default:{error:vi.fn(),success:vi.fn()}}));
import { PaidImageReviews } from '../src/components/admin/PaidImageReviews';
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.clearAllMocks()});
describe('manual paid review requires evidence and confirmation',()=>{
 it('cancel sends nothing, confirmed review includes decision and evidence',async()=>{
  api.list.mockResolvedValue({items:[{id:'fixture',model:'image',requestId:'stable-upstream-id'}]});api.resolve.mockResolvedValue({resolved:true});
  const prompt=vi.spyOn(window,'prompt').mockReturnValue(null);const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
  render(<PaidImageReviews/>);
  const button=await screen.findByRole('button',{name:'已核实未收费，释放额度'});
  fireEvent.click(button);expect(api.resolve).not.toHaveBeenCalled();
  prompt.mockReturnValue('Verified upstream statement indicates request was not billed');fireEvent.click(button);expect(api.resolve).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);fireEvent.click(button);
  await waitFor(()=>expect(api.resolve).toHaveBeenCalledExactlyOnceWith('fixture',{decision:'confirmed_no_charge',evidence:'Verified upstream statement indicates request was not billed'}));
 });
 it('shows errors instead of hiding unresolved work as an empty list',async()=>{
  api.list.mockRejectedValue(Error('offline'));render(<PaidImageReviews/>);
  expect(await screen.findByRole('alert')).toHaveTextContent('加载失败');
 });
});
