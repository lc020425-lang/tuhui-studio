import axios, { AxiosHeaders } from 'axios';
import { useAdminStore, useUserStore } from '../auth/session';

const api = axios.create({ baseURL: '/api', timeout: 120_000, withCredentials: true });

function isAdminApiRequest(url: string): boolean {
  const path = url.split(/[?#]/, 1)[0];
  return ['/admin', '/config/admin', '/prompt-library/admin', '/platforms/admin']
    .some(prefix => path === prefix || path.startsWith(`${prefix}/`))
    || path === '/auth/change-password';
}

// Capture credentials in the caller's turn; a queued interceptor could otherwise
// attach a newly logged-in account's token to the previous account's action.
api.interceptors.request.use(cfg => {
  const token = isAdminApiRequest(cfg.url || '')
    ? useAdminStore.getState().token
    : useUserStore.getState().token || ((cfg.url || '').split(/[?#]/, 1)[0] === '/runtime-status' ? useAdminStore.getState().token : null);
  if (token) cfg.headers.Authorization = `Bearer ${token}`;
  return cfg;
}, undefined, { synchronous: true });

// 响应拦截器：
// 1) 把后端的 { error } 文案覆盖到 err.message，让所有调用点的 err.message 显示真实原因
// 2) 401 只使本次请求携带的对应会话失效，不能清除后来登录的新会话
api.interceptors.response.use(
  res => res,
  (error) => {
    const backendMsg = error?.response?.data?.error;
    const validationDetails = error?.response?.data?.details;
    const requestPath = error?.config?.url || '';
    const isLoginRequest = requestPath === '/auth/login'
      || requestPath === '/user-auth/login'
      || requestPath === '/user-auth/register';
    if (typeof backendMsg === 'string' && backendMsg) {
      const firstDetail = Array.isArray(validationDetails) ? validationDetails[0] : undefined;
      error.message = backendMsg === 'Invalid request'
        && firstDetail
        && typeof firstDetail.field === 'string'
        && typeof firstDetail.message === 'string'
        ? `Invalid request: ${firstDetail.field} ${firstDetail.message}`
        : backendMsg;
    }
    if (error?.response?.status === 401 && !isLoginRequest) {
      const adminRequest = isAdminApiRequest(requestPath);
      const store = adminRequest ? useAdminStore.getState() : useUserStore.getState();
      const authorization = AxiosHeaders.from(error?.config?.headers).get('Authorization');
      if (store.token && authorization === `Bearer ${store.token}`) {
        store.logout();
        const path = window.location.pathname;
        const onAdminPage = /^\/(?:admin(?:\/|$)|admin-embedded(?:\/|$)|platform-admin(?:\/|$))/.test(path);
        if (adminRequest && useUserStore.getState().token) {
          // An expired admin capability must not destroy a valid ordinary-user session.
          if (onAdminPage) window.location.href = '/no-access';
        } else if (path !== '/login') {
          const redirect = path + window.location.search + window.location.hash;
          window.location.href = `/login?redirect=${encodeURIComponent(redirect)}`;
        }
      }
    }
    return Promise.reject(error);
  }
);

export { api as apiClient };
