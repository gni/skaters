import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { bundleBudget } from './tools/bundle-budget.ts';
import { publicShellWorker } from './tools/public-shell-worker.ts';

function excludePrivateConsole(): Plugin {
  return {
    name: 'skaters-exclude-private-console',
    apply: 'build',
    generateBundle(_options, bundle) {
      for (const artifact of Object.values(bundle)) {
        if (artifact.type !== 'chunk') continue;
        for (const id of Object.keys(artifact.modules)) {
          const path = id.replace(/\\/g, '/');
          if (path.includes('/src/features/admin/') || path.includes('/console/')) {
            this.error(`Private console module included in public build: ${id}`);
          }
        }
      }
    },
  };
}

function readTlsOptions(directory: string) {
  try {
    return {
      cert: readFileSync(join(directory, 'fullchain.pem')),
      key: readFileSync(join(directory, 'privkey.pem')),
      minVersion: 'TLSv1.3' as const,
      ecdhCurve: 'X25519MLKEM768',
      ciphers: 'TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256',
    };
  } catch (cause) {
    throw new Error(`Cannot read the TLS certificate or key in ${directory}. For Docker, put readable fullchain.pem and privkey.pem files in the repository's certs directory. For local certificates, see frontend/README.md.`, { cause });
  }
}

export default defineConfig(({ command, mode }) => {
  const tlsDir = command === 'serve' ? process.env.SKATERS_TLS_DIR : undefined;
  const https = tlsDir ? readTlsOptions(tlsDir) : undefined;
  const env: Record<string, string> = command === 'serve' && !process.env.API_PROXY_TARGET
    ? loadEnv(mode, process.cwd(), 'API_PROXY_TARGET') : {};
  if (process.env.API_PROXY_TARGET) env.API_PROXY_TARGET = process.env.API_PROXY_TARGET;
  const backend = env.API_PROXY_TARGET || 'http://localhost:8000';

  return {
    envDir: command === 'build' || tlsDir ? false : undefined,
    plugins: [react(), tailwindcss(), excludePrivateConsole(), publicShellWorker(), bundleBudget('public', { initialJs: 320000, initialCss: 50000, largestJs: 120000, totalJs: 450000, fonts: 1500000 })],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
    },
    build: { sourcemap: false },
    server: {
      fs: {
        deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/src/features/admin/**', '**/console/**', '**/dist-console/**'],
      },
      https,
      host: tlsDir ? '0.0.0.0' : '127.0.0.1',
      port: 3000,
      strictPort: true,
      cors: false,
      proxy: {
        '/api': {
          target: backend,
          changeOrigin: false,
          rewrite: (path) => path.replace(/^\/api(?=\/|$)/, ''),
        },
        '/location/ws': {
          target: backend,
          changeOrigin: false,
          ws: true,
        },
      },
    },
    preview: { host: '127.0.0.1', port: 3000, strictPort: true, cors: false },
  };
});
