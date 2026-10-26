import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn(), success: vi.fn(), error: vi.fn() }));
vi.mock('../src/api', () => ({ getUserImageApiKeys: mocks.list, saveUserImageApiKey: mocks.save }));
vi.mock('react-hot-toast', () => ({ default: { success: mocks.success, error: mocks.error } }));
import { UserImageApiKeysDialog } from '../src/components/admin/UserImageApiKeysDialog';
beforeEach(() => {
  vi.clearAllMocks();
  mocks.list.mockResolvedValue([{ provider: 'custom-image-provider', displayName: 'GPT-4K', baseUrl: 'https://images.example/v1', configured: true, maskedApiKey: 'sk-********abcd', isActive: true }]);
  mocks.save.mockResolvedValue({ success: true });
});
afterEach(cleanup);

describe('admin user image key configuration', () => {
  it('shows a mask and submits a replacement only for the selected user and group', async () => {
    render(<UserImageApiKeysDialog user={{ id: 'user-1', username: 'alpha' }} onClose={() => undefined} />);
    await screen.findByText('GPT-4K');
    const input = screen.getByLabelText('GPT-4K API Key');
    expect(input).toHaveValue('');
    expect(screen.getByRole('button', { name: '保存 Key' })).toBeDisabled();
    fireEvent.change(input, { target: { value: 'new-user-key' } });
    fireEvent.click(screen.getByRole('button', { name: '保存 Key' }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith('user-1', 'custom-image-provider', 'new-user-key'));
    await waitFor(() => expect(input).toHaveValue(''));
    expect(mocks.list).toHaveBeenCalledWith('user-1');
  });
  it('removes only the selected group key without sending a masked value as a real key', async () => {
    render(<UserImageApiKeysDialog user={{ id: 'user-2', username: 'beta' }} onClose={() => undefined} />);
    await screen.findByText('GPT-4K');
    fireEvent.click(screen.getByRole('button', { name: '移除' }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledWith('user-2', 'custom-image-provider', ''));
  });
});
