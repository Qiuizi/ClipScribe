/**
 * 把 src/shared/platforms.json 和 formats.json 写进 site/index.html 的标记区。
 * 改平台或格式后重跑：node site/generate.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const siteDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(siteDir, '..');
const htmlPath = path.join(siteDir, 'index.html');

const platforms = JSON.parse(fs.readFileSync(path.join(root, 'src/shared/platforms.json'), 'utf8'));
const formats = JSON.parse(fs.readFileSync(path.join(root, 'src/shared/formats.json'), 'utf8'));

function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

const statusOrder = ['verified', 'experimental', 'login', 'unsupported'];
const previewText = { native: '直接播放', proxy: '预览代理' };
const extLabel = { mp4: 'MP4', mov: 'MOV', mkv: 'MKV', avi: 'AVI', webm: 'WebM', flv: 'FLV', mp3: 'MP3', wav: 'WAV', m4a: 'M4A', flac: 'FLAC', ogg: 'OGG' };

function platformsHtml() {
  const groups = statusOrder
    .map((status) => ({
      status,
      label: platforms.statusText?.[status] || status,
      items: platforms.platforms.filter((item) => item.status === status),
    }))
    .filter((group) => group.items.length);

  const blocks = groups.map((group) => {
    const rows = group.items.map((item) => `          <div>
            <dt>${esc(item.name)}</dt>
            <dd>${esc(item.note)}</dd>
          </div>`).join('\n');
    return `      <div class="group">
        <h3>${esc(group.label)}<span class="count">${group.items.length}</span></h3>
        <dl class="plist">
${rows}
        </dl>
      </div>`;
  }).join('\n');

  return `      <p class="measure">贴入链接或整段分享文案，会显示进度，也可以取消。下载用随包的 yt-dlp ${esc(platforms.ytDlpVersion)}。下面按状态分组，名单更新于 ${esc(platforms.updated)}。</p>
${blocks}`;
}

function formatsHtml() {
  const rows = formats.formats.map((item) => {
    const preview = previewText[item.preview] || item.preview;
    const kept = `仍为 ${extLabel[item.ext] || String(item.ext)}`;
    return `          <tr>
            <th scope="row">${esc(item.label)}</th>
            <td>${esc(preview)}</td>
            <td>${esc(kept)}</td>
          </tr>`;
  }).join('\n');

  const count = formats.formats.length;
  return `      <p class="measure">下面 ${count} 种组合都在打包版上做过导入、预览、转写、普通导出和无损导出。样例大约 4 秒，只说明链路能走通。标成预览代理的，是先转一份小文件用来看，导出仍用原片。</p>
      <table>
        <thead>
          <tr>
            <th scope="col">格式</th>
            <th scope="col">预览</th>
            <th scope="col">无损导出</th>
          </tr>
        </thead>
        <tbody>
${rows}
        </tbody>
      </table>`;
}

function replaceBlock(html, name, inner) {
  const pattern = new RegExp(`<!-- @gen:${name} -->[\\s\\S]*?<!-- @/gen:${name} -->`);
  if (!pattern.test(html)) throw new Error(`找不到标记 @gen:${name}`);
  return html.replace(pattern, `<!-- @gen:${name} -->\n${inner}\n      <!-- @/gen:${name} -->`);
}

const before = fs.readFileSync(htmlPath, 'utf8');
let next = replaceBlock(before, 'platforms', platformsHtml());
next = replaceBlock(next, 'formats', formatsHtml());
if (next !== before) fs.writeFileSync(htmlPath, next);
const verified = platforms.platforms.filter((item) => item.status === 'verified').length;
console.log(`platforms ${platforms.platforms.length} (verified ${verified}), formats ${formats.formats.length}`);
