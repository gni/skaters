import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const MAX_FILES = 160;
const MAX_BYTES = 12 * 1024 * 1024;
const PUBLIC_FILES = ['app-icon.svg', 'favicon.svg', 'manifest.webmanifest', 'theme-init.js'];
const OPTIONAL_INSTALL_ICONS = ['favicon.ico', 'apple-touch-icon.png', 'app-icon-192.png', 'app-icon-512.png'];
const ASSET = /^assets\/[A-Za-z0-9._-]+-[A-Za-z0-9_-]{6,}\.(?:js|css|woff2?|ttf|svg|png|webp|ico)$/;
const workerTemplate = fileURLToPath(new URL('./public-shell-worker.js', import.meta.url));

/** Generate a worker only for the public web build, never console or native. */
export function publicShellWorker(): Plugin {
  return {
    name: 'skaters-public-shell-worker',
    apply: 'build',
    enforce: 'post',
    writeBundle(options, bundle) {
      if (!options.dir) this.error('Public shell build requires an output directory.');
      const directory = resolve(options.dir!);
      const installIcons = OPTIONAL_INSTALL_ICONS.filter(file => existsSync(resolve(directory, file)));
      const files = [...new Set(['index.html', ...PUBLIC_FILES, ...installIcons, ...Object.keys(bundle).filter(name => ASSET.test(name))])].sort();
      if (files.length > MAX_FILES) this.error('Public shell manifest exceeds its file budget.');
      let totalBytes = 0;
      const manifest = files.map(file => {
        const bytes = readFileSync(resolve(directory, file));
        totalBytes += bytes.length;
        return { path: `/${file}`, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
      });
      if (totalBytes > MAX_BYTES) this.error('Public shell manifest exceeds its byte budget.');
      const template = readFileSync(workerTemplate, 'utf8');
      const version = createHash('sha256').update(JSON.stringify(manifest)).update(template).digest('hex').slice(0, 32);
      writeFileSync(resolve(directory, 'sw.js'), `const SHELL_VERSION = ${JSON.stringify(version)};\nconst SHELL_MANIFEST = ${JSON.stringify(manifest)};\n${template}`);
    },
  };
}
