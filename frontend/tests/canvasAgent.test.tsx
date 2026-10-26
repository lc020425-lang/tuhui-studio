import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { App } from 'antd';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentPanel } from '../src/infinite-canvas/components/agent/agent-panel';
import { selectCanvasAccount } from '../src/infinite-canvas/lib/canvas-account';
import { useAgentStore } from '../src/infinite-canvas/stores/use-agent-store';
import { fetchAgentJson } from '../src/infinite-canvas/services/api/canvas-agent';

describe('real Agent panel', () => {
  afterEach(() => { cleanup(); selectCanvasAccount(null, null); vi.unstubAllGlobals(); });
  it('opens connection settings without an unsolicited request or a fake connected state', async () => {
    const fetch = vi.fn();
    const events = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('EventSource', events);
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
    selectCanvasAccount('token', 'agent-owner');
    useAgentStore.getState().openPanel();
    await act(async () => { render(<MemoryRouter><App><AgentPanel /></App></MemoryRouter>); });
    await waitFor(() => expect(screen.getByText(/Agent 尚未连接/)).toBeVisible(), { timeout: 2000 });
    expect(useAgentStore.getState()).toMatchObject({ connected: false, enabled: false });
    expect(fetch).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
    await expect(fetchAgentJson('http://127.0.0.1:17371', '', '/agent/codex/turn')).rejects.toThrow('尚未配置或连接');
    expect(fetch).not.toHaveBeenCalled();
  });
});
