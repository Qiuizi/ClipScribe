/**
 * 从三份手写 SVG 栅格化图标。
 * 16 用 icon-small.svg，24/32/48 用 icon-24.svg，64 及以上用 icon.svg。
 * 不把大图缩小成 16 或 24。
 *
 * 用法：node scripts/build-icons.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '..');
const iconDir = path.join(root, 'build/icons');
const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];
const icoSizes = [16, 24, 32, 48, 64, 128, 256];

function sourceFor(size) {
  if (size <= 16) return path.join(iconDir, 'icon-small.svg');
  if (size <= 48) return path.join(iconDir, 'icon-24.svg');
  return path.join(iconDir, 'icon.svg');
}

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  return candidates.find((file) => fs.existsSync(file));
}

function pngIco(images) {
  const count = images.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);
  const dir = Buffer.alloc(16 * count);
  let offset = 6 + 16 * count;
  const parts = [header, dir];
  images.forEach((img, index) => {
    const at = index * 16;
    dir[at] = img.size >= 256 ? 0 : img.size;
    dir[at + 1] = img.size >= 256 ? 0 : img.size;
    dir.writeUInt16LE(1, at + 4);
    dir.writeUInt16LE(32, at + 6);
    dir.writeUInt32LE(img.png.length, at + 8);
    dir.writeUInt32LE(offset, at + 12);
    offset += img.png.length;
    parts.push(img.png);
  });
  return Buffer.concat(parts);
}

const executablePath = chromePath();
if (!executablePath) {
  console.error('找不到 Chrome / Chromium，无法从 SVG 栅格化');
  process.exit(1);
}

const browser = await chromium.launch({
  executablePath,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

const pngs = new Map();
for (const size of sizes) {
  const svg = fs.readFileSync(sourceFor(size));
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  const b64 = svg.toString('base64');
  await page.setContent(
    `<!doctype html><style>html,body{margin:0;background:transparent}</style><img width="${size}" height="${size}" src="data:image/svg+xml;base64,${b64}" />`
  );
  const file = path.join(iconDir, `icon-${size}.png`);
  await page.locator('img').screenshot({ path: file, omitBackground: true });
  pngs.set(size, fs.readFileSync(file));
  await page.close();
  console.log(`icon-${size}.png <= ${path.basename(sourceFor(size))}`);
}
await browser.close();

const ico = pngIco(icoSizes.map((size) => ({ size, png: pngs.get(size) })));
fs.writeFileSync(path.join(root, 'build/icon.ico'), ico);
fs.copyFileSync(pngs.has(256) ? path.join(iconDir, 'icon-256.png') : path.join(iconDir, 'icon-256.png'), path.join(root, 'resources/icon.png'));
fs.copyFileSync(path.join(iconDir, 'icon-32.png'), path.join(root, 'site/favicon-32.png'));
fs.copyFileSync(path.join(iconDir, 'icon-small.svg'), path.join(root, 'site/favicon.svg'));
fs.copyFileSync(path.join(iconDir, 'icon-small.svg'), path.join(root, 'src/renderer/public/favicon.svg'));
console.log(`build/icon.ico ${ico.length} bytes, 256 layer is PNG`);

const check = spawnSync('file', [path.join(root, 'build/icon.ico'), path.join(iconDir, 'icon-16.png')], { encoding: 'utf8' });
if (check.stdout) console.log(check.stdout.trim());
