// ClipScribe 2.0 is a hand-authored landing page. Do not regenerate it from the
// 0.6.0 Electron online-platform and media-format manifests.
import fs from 'node:fs';
const html = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');
for (const section of ['main','workflow','download']) {
  if (!html.includes('id="' + section + '"')) throw new Error('Missing section: ' + section);
}
if (!html.includes('ClipScribe-2.0.0-Windows-x64.zip')) {
  throw new Error('The Windows x64 download link is missing.');
}
console.log('ClipScribe 2.0 landing page anchors and download link are present.');
