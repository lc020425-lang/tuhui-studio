import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  API_ENDPOINT_DOCS,
  ApiEndpointInfoModal,
} from '../src/components/admin/VersionUpdateModal';

afterEach(cleanup);

describe('ApiEndpointInfoModal & API endpoint catalog contract', () => {
  it('documents verified backend route paths and rejects retired/drifted paths', () => {
    const paths = API_ENDPOINT_DOCS.map(item => `${item.method} ${item.path}`);
    expect(paths).toContain('POST /api/user-auth/login');
    expect(paths).toContain('GET /api/user-auth/me');
    expect(paths).toContain('GET /api/config/catalog');
    expect(paths).toContain('GET /api/generate/status/:id');
    expect(paths).toContain('POST /api/prompt/generate');
    expect(paths).toContain('POST /api/prompt/product-understanding');
    expect(paths).toContain('POST /api/prompt/product-suite');
    expect(paths).toContain('PUT /api/admin/site-config');

    expect(paths).not.toContain('GET /api/generate/:id/status');
    expect(paths).not.toContain('POST /api/prompt/optimize');
    expect(paths).not.toContain('PUT /api/admin/config');

    for (const item of API_ENDPOINT_DOCS) {
      expect(item.path.startsWith('/api/')).toBe(true);
      const curl = item.curl('http://127.0.0.1:3001');
      expect(curl).toContain('http://127.0.0.1:3001/api/');
    }
  });

  it('filters endpoints by category and search keyword inside the modal', () => {
    render(<ApiEndpointInfoModal open={true} onClose={() => undefined} />);
    expect(screen.getByRole('dialog', { name: 'API 接口' })).toBeInTheDocument();
    expect(screen.getByText('/api/generate/status/:id')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '管理与监控' }));
    expect(screen.getByText('/api/admin/site-config')).toBeInTheDocument();
    expect(screen.queryByText('/api/generate/status/:id')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('搜索接口说明'), { target: { value: 'realtime' } });
    expect(screen.getByText('/api/admin/monitor/realtime')).toBeInTheDocument();
    expect(screen.queryByText('/api/admin/site-config')).not.toBeInTheDocument();
  });
});
