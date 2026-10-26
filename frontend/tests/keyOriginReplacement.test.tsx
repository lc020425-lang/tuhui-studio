import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/api', () => ({
  getUserImageApiKeys: vi.fn().mockResolvedValue([{ provider: 'custom-image-provider', displayName: 'GPT-2K', baseUrl: 'https://api.cqyxcy.cn/v1', configured: true, needsReplacement: true, maskedApiKey: 'old********key', isActive: true }]),
  saveUserImageApiKey: vi.fn(),
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
import { UserImageApiKeysDialog } from '../src/components/admin/UserImageApiKeysDialog';
afterEach(cleanup);
describe('API origin switch notice', () => {
  it('marks the previous issuer key as requiring replacement without putting the mask in the password input', async () => {
    render(<UserImageApiKeysDialog user={{ id: 'user-1', username: 'alpha' }} onClose={() => undefined} />);
    expect(await screen.findByText('接口地址已切换 · 需要更换 Key')).toBeInTheDocument();
    expect(screen.getByLabelText('GPT-2K API Key')).toHaveValue('');
    expect(screen.getByRole('button', { name: '移除' })).not.toBeDisabled();
  });
});
