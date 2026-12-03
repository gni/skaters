import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';

export type BundleLimits = Readonly<{
  initialJs: number;
  initialCss: number;
  largestJs: number;
  totalJs: number;
  fonts: number;
}>;

/** Measure emitted assets, excluding lazy imports from the initial dependency graph. */
export function bundleBudget(label: string, limits?: BundleLimits): Plugin {
  return {
    name: `skaters-bundle-budget-${label}`,
    apply: 'build',
    generateBundle(_options, bundle) {
      const visited = new Set<string>();
      const initialCss = new Set<string>();
      const gzipSize = (data: string | Uint8Array) => gzipSync(data).byteLength;
      let initialJs = 0;
      let totalJs = 0;
      let largestJs = 0;
      let fonts = 0;
      const visit = (name: string) => {
        if (visited.has(name)) return;
        visited.add(name);
        const artifact = bundle[name];
        if (!artifact || artifact.type !== 'chunk') return;
        initialJs += gzipSize(artifact.code);
        for (const css of artifact.viteMetadata?.importedCss ?? []) initialCss.add(css);
        for (const dependency of artifact.imports) visit(dependency);
      };
      for (const artifact of Object.values(bundle)) {
        if (artifact.fileName.endsWith('.map')) this.error(`Unexpected production source map: ${artifact.fileName}`);
        if (artifact.type === 'chunk') {
          const bytes = gzipSize(artifact.code);
          totalJs += bytes;
          largestJs = Math.max(largestJs, bytes);
          if (artifact.isEntry) visit(artifact.fileName);
        } else if (/\.(woff2?|ttf|otf)$/i.test(artifact.fileName)) {
          fonts += typeof artifact.source === 'string' ? Buffer.byteLength(artifact.source) : artifact.source.byteLength;
        }
      }
      let cssBytes = 0;
      for (const name of initialCss) {
        const artifact = bundle[name];
        if (artifact?.type === 'asset') cssBytes += gzipSize(artifact.source);
      }
      const measured: BundleLimits = { initialJs, initialCss: cssBytes, largestJs, totalJs, fonts };
      this.info(`${label} bundle bytes (JS/CSS gzip, fonts emitted): ${JSON.stringify(measured)}`);
      if (limits) {
        const exceeded = (Object.keys(limits) as Array<keyof BundleLimits>).filter(key => measured[key] > limits[key]);
        if (exceeded.length) this.error(exceeded.map(key => `${label} ${key}: ${measured[key]} exceeds ${limits[key]} bytes`).join('\n'));
      }
    },
  };
}
