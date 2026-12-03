import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => {
  if (command !== 'build') {
    throw new Error('Desktop assets require the packaged native runtime');
  }
  return {
    root: fileURLToPath(new URL('../multiplatform/desktop/', import.meta.url)),
    base: './',
    envDir: false,
    publicDir: false,
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
      dedupe: ['react', 'react-dom', 'react-router-dom'],
    },
    build: {
      outDir: 'web-assets',
      sourcemap: false,
    },
  };
});
