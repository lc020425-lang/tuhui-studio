import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { themeDocumentPlugin } from './theme-bootstrap';

const frontendRoot = fileURLToPath(new URL('.', import.meta.url));
const backendEnvironmentPath = resolve(frontendRoot, '..', 'backend', '.env');

function valueFromEnvironmentFile(name: string): string | undefined {
  if (!existsSync(backendEnvironmentPath)) return undefined;
  const matcher = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*(.*)$`);
  const line = readFileSync(backendEnvironmentPath, 'utf8').replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .find(candidate => matcher.test(candidate));
  if (!line) return undefined;

  const match = line.match(matcher);
  if (!match) return undefined;
  const raw = match[1].trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    return raw.slice(1, -1);
  }
  return raw.replace(/\s+#.*$/, '').trim();
}

function port(value: string | undefined, fallback: number): number {
  if (!value || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65_535 ? parsed : fallback;
}

function allowedHosts(value: string | undefined): string[] | undefined {
  const hosts = (value || '').split(',').map(host => host.trim()).filter(Boolean);
  return hosts.length ? hosts : undefined;
}

export function createProxyConfiguration(backendPort: number) {
  const target = `http://127.0.0.1:${backendPort}`;
  return {
    '/api': { target, changeOrigin: true, xfwd: true },
    '/uploads': { target, changeOrigin: true, xfwd: true },
    '/videos': { target, changeOrigin: true, xfwd: true },
  };
}

export default defineConfig(({ mode }) => {
  const frontendEnvironment = loadEnv(mode, frontendRoot, '');
  const backendPort = port(
    process.env.BACKEND_PORT
      || process.env.PORT
      || frontendEnvironment.BACKEND_PORT
      || frontendEnvironment.VITE_BACKEND_PORT
      || valueFromEnvironmentFile('PORT'),
    3001,
  );
  const frontendPort = port(
    process.env.FRONTEND_PORT
      || frontendEnvironment.FRONTEND_PORT
      || valueFromEnvironmentFile('FRONTEND_PORT'),
    5173,
  );
  const host = process.env.VITE_HOST || frontendEnvironment.VITE_HOST || '0.0.0.0';
  const hosts = allowedHosts(process.env.VITE_ALLOWED_HOSTS || frontendEnvironment.VITE_ALLOWED_HOSTS);
  const proxy = createProxyConfiguration(backendPort);

  return {
  plugins: [themeDocumentPlugin(), react()],
  define: {
    // Required by the vendored infinite-canvas runtime (see src/infinite-canvas).
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version || '1.0.0'),
    __APP_RELEASES__: JSON.stringify([]),
  },
  resolve: {
    alias: {
      '@': resolve(frontendRoot, 'src'),
      '@ic': resolve(frontendRoot, 'src', 'infinite-canvas'),
    },
  },
  server: {
    port: frontendPort,
    host,
    strictPort: true,
    allowedHosts: hosts,
    proxy,
  },
  preview: {
    port: frontendPort,
    host,
    strictPort: true,
    allowedHosts: hosts,
    proxy,
  },
  build: {
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        // 把重型第三方库拆成独立 chunk，利用浏览器缓存 + 并行加载
        manualChunks: {
          'react-vendor': ['react', 'react-dom', 'react-router-dom'],
          'charts':       ['recharts'],          // 仅管理后台用
          'motion':       ['framer-motion'],     // 动画库
          'ui-vendor':    ['lucide-react', 'react-hot-toast'],
          'canvas-antd':  ['antd', '@ant-design/icons'],
          'canvas-markdown': ['streamdown'],
        },
      },
    },
  },
  };
});
