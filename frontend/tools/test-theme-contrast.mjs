import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const css = readFileSync(new URL('../src/shared/styles/theme.css', import.meta.url), 'utf8');
const presets = ['blue', 'emerald', 'rose', 'orange', 'navy', 'azure'];

function declarations(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `Missing selector: ${selector}`);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
}

function rgb(value) {
  assert.match(value ?? '', /^#[0-9a-f]{6}$/i);
  return value.slice(1).match(/../g).map(channel => parseInt(channel, 16) / 255);
}

function luminance(color) {
  return color.reduce((sum, channel, index) => {
    const linear = channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    return sum + [0.2126, 0.7152, 0.0722][index] * linear;
  }, 0);
}

function contrast(a, b) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const base = declarations(':root');
const dark = { ...base, ...declarations(":root[data-theme='dark']") };

test('Startup and install colors match the theme background tokens', () => {
  const lightColor = base['--background'];
  const darkColor = dark['--background'];
  for (const path of ['index.html', 'console/index.html', 'public/theme-init.js', 'console/public/assets/theme-init.js', 'src/shared/styles/appearance.ts']) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    assert.ok(source.includes(lightColor), `${path}: light startup color`);
    assert.ok(source.includes(darkColor), `${path}: dark startup color`);
    if (path.endsWith('.html')) {
      assert.ok(source.includes(`<meta name="theme-color" content="${darkColor}"`), `${path}: initial browser chrome`);
    }
  }
  const manifest = JSON.parse(readFileSync(new URL('../public/manifest.webmanifest', import.meta.url), 'utf8'));
  assert.equal(manifest.background_color, darkColor);
  assert.equal(manifest.theme_color, darkColor);
  assert.equal(manifest.display, 'standalone');
  for (const icon of manifest.icons) {
    assert.match(icon.src, /^\/[\w.-]+$/);
    assert.ok(readFileSync(new URL(`../public${icon.src}`, import.meta.url)).length > 0);
  }
});

for (const [theme, tokens] of [['light', base], ['dark', dark]]) {
  test(`${theme}: surface text, control boundaries and six accent presets`, () => {
    const surfaces = ['--background', '--card', '--secondary'].map(name => rgb(tokens[name]));
    if (theme === 'dark') surfaces.push(rgb(tokens['--popover']));
    let minimumText = Infinity;
    let minimumBoundary = Infinity;
    function checkText(foreground, background, label) {
      const ratio = contrast(foreground, background);
      assert.ok(ratio >= 4.5, `${label}: ${ratio.toFixed(2)}:1`);
      minimumText = Math.min(minimumText, ratio);
    }
    for (const surface of surfaces) {
      for (const name of ['--foreground', '--secondary-text', '--muted-foreground']) {
        checkText(rgb(tokens[name]), surface, name);
      }
      const boundary = contrast(rgb(tokens['--control-boundary']), surface);
      assert.ok(boundary >= 3, `Control boundary: ${boundary.toFixed(2)}:1`);
      minimumBoundary = Math.min(minimumBoundary, boundary);
    }
    for (const preset of presets) {
      const fill = rgb(tokens[`--palette-${preset}`]);
      const foreground = rgb(tokens['--primary-foreground']);
      checkText(foreground, fill, `${preset} button`);
      if (theme === 'dark') {
        const hover = tokens['--primary-hover'].match(/^color-mix\(in srgb, var\(--primary\) (\d+)%, #000000\)$/);
        assert.ok(hover, 'Expected dark hover mix with black');
        checkText(foreground, fill.map(channel => channel * Number(hover[1]) / 100), `${preset} hover`);
      }
      const selector = theme === 'dark' ? `:root[data-theme='dark'][data-color='${preset}']` : `:root[data-color='${preset}']`;
      const accent = rgb(declarations(selector)['--primary-text']);
      for (const surface of surfaces) checkText(accent, surface, `${preset} accent text`);
    }
    console.log(`${theme}: minimum sampled text contrast ${minimumText.toFixed(2)}:1; control boundary ${minimumBoundary.toFixed(2)}:1`);
  });
}
