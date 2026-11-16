import { forceReLogin } from '../api';
import { useUserStore } from '../store';

/** Credentials are attached only to the host's own companion endpoints. */
export function createCompanionFetch(userId: string, token: string, request: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.origin !== window.location.origin || !(['/api/companion/chat', '/api/companion/config', '/api/companion/care', '/api/chat-attachments'].includes(url.pathname) || /^\/api\/chat-attachments\/[a-f0-9-]{36}\/(preview|content)$/i.test(url.pathname)) || url.search || url.hash) throw new Error('桌宠只连接当前站点的聊天服务');
    const current = useUserStore.getState();
    if (current.userId !== userId || current.token !== token) throw new DOMException('账号已切换', 'AbortError');
    const headers = new Headers(init?.headers);
    headers.set('Authorization', 'Bearer ' + token);
    const response = await request(url.href, { ...init, headers, credentials: 'same-origin' });
    if (response.status === 401) forceReLogin('user', token);
    const latest = useUserStore.getState();
    if (latest.userId !== userId || latest.token !== token) throw new DOMException('账号已切换', 'AbortError');
    return response;
  };
}
