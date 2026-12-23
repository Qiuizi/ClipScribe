// ClipScribe 3.1 is a hand-authored landing page. Do not regenerate it from the
// 0.6.0 Electron online-platform and media-format manifests.
import fs from 'node:fs';
const html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
for (const section of ['main','features','screens','workflow','download']) {
  if (!html.includes('id="' + section + '"')) throw new Error('Missing section: ' + section);
}
for (const required of [
  'https://github.com/Qiuizi/ClipScribe/releases/download/v3.1.0/ClipScribe-3.1.0-Windows-x64.zip',
  'https://github.com/Qiuizi/ClipScribe/releases/tag/v3.1.0',
  'https://github.com/Qiuizi/ClipScribe/releases/download/v3.1.0/SHA256SUMS.txt',
  '108c8cf070bbe5f8ff06c242895b66d5d34790fe9c87435acb78246b80a79394',
  'ClipScribe-2.0.0-Windows-x64.zip',
  'https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0',
]) {
  if (!html.includes(required)) throw new Error('Missing required release link or checksum: ' + required);
}
for (const asset of ['v31-script.png','v31-highlights.png','v31-stage.png','v31-ai.png']) {
  const path = new URL('./screenshots/' + asset, import.meta.url);
  if (!fs.existsSync(path)) throw new Error('Missing screenshot asset: ' + asset);
  if (!html.includes('./screenshots/' + asset)) throw new Error('Screenshot not referenced: ' + asset);
}
// Every local asset referenced by the landing page must exist next to it.
for (const m of html.matchAll(/(?:src|href)="\.\/([^"]+)"/g)) {
  const rel = decodeURIComponent(m[1].split('#')[0].split('?')[0]);
  if (rel === '' ) continue;
  const path = new URL('./' + rel, import.meta.url);
  if (!fs.existsSync(path)) throw new Error('Missing local asset referenced by index.html: ' + rel);
}
console.log('ClipScribe 3.1 landing page sections, downloads, checksum and assets are present.');