import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { bundleBudget } from './tools/bundle-budget.ts';
import { consoleMessages } from './tools/console-messages.ts';

export default defineConfig({
  root: fileURLToPath(new URL('./console', import.meta.url)),
  envDir: false,
  publicDir: fileURLToPath(new URL('./console/public', import.meta.url)),
  plugins: [consoleMessages(), react(), tailwindcss(), bundleBudget('console', { initialJs: 170000, initialCss: 22000, largestJs: 170000, totalJs: 170000, fonts: 1050000 })],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    outDir: fileURLToPath(new URL('./dist-console', import.meta.url)),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: { host: '127.0.0.1', port: 3001, strictPort: true, cors: false },
  preview: { host: '127.0.0.1', port: 3001, strictPort: true, cors: false },
});
