import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, normalizePath, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { demoBuildOverrides } from './src/demo/buildOverrides.ts';

const source = normalizePath(fileURLToPath(new URL('./src', import.meta.url)));

function staticApiTransport(): Plugin {
  return {
    name: 'skaters-static-api-transport',
    enforce: 'pre',
    resolveId(id, importer) {
      if (!importer) return;
      const from = normalizePath(importer).split('?')[0];
      if ((from === `${source}/shared/platform/index.ts` && id === './browser/network') ||
          (from === `${source}/shared/platform/browser/errorReports.ts` && id === './network')) {
        return `${source}/demo/api.ts`;
      }
      if (from === `${source}/shared/platform/index.ts` && id === './browser/location') {
        return `${source}/demo/location.ts`;
      }
      if (from === `${source}/shared/platform/index.ts` && id === './browser/locationSocket') {
        return `${source}/demo/locationSocket.ts`;
      }
    },
    generateBundle(_options, bundle) {
      for (const artifact of Object.values(bundle)) {
        if (artifact.type !== 'chunk') continue;
        for (const id of Object.keys(artifact.modules)) {
          const path = normalizePath(id);
          if (path.includes('/src/features/admin/') || path.includes('/console/')) {
            this.error(`Private console module included in static build: ${id}`);
          }
          if (path === `${source}/shared/platform/browser/network.ts`) {
            this.error('Production API transport included in static build');
          }
          if (path === `${source}/shared/platform/browser/locationSocket.ts`) {
            this.error('Production live location socket included in static build');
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
    throw new Error(`Cannot read demo TLS certificates in ${directory}. Ensure fullchain.pem and privkey.pem exist and are readable by the demo process.`, { cause });
  }
}

export default defineConfig(({ command }) => {
  const tlsDir = command === 'serve' ? process.env.SKATERS_TLS_DIR : undefined;
  const https = tlsDir ? readTlsOptions(tlsDir) : undefined;

  return {
    envDir: false,
    plugins: [staticApiTransport(), demoBuildOverrides(source), react(), tailwindcss()],
    define: {
      'import.meta.env.VITE_OPEN_METEO_ENABLED': JSON.stringify('true'),
      'import.meta.env.VITE_OPEN_METEO_AIR_QUALITY_ENABLED': JSON.stringify('true'),
    },
    resolve: { alias: { '@': source } },
    build: {
      outDir: 'dist-demo',
      emptyOutDir: true,
      sourcemap: false,
      rollupOptions: {
        input: fileURLToPath(new URL('./demo.html', import.meta.url)),
      },
    },
    server: { host: '127.0.0.1', port: 4173, strictPort: true, cors: false, https },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true, cors: false, https },
  };
});
