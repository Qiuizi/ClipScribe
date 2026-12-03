/**
 * 从 src/shared/platforms.json 生成 docs/supported-platforms.md（唯一数据源是 JSON）。
 * 用法：node scripts/gen-platforms-doc.cjs          写文件
 *       node scripts/gen-platforms-doc.cjs --check  只检查文档是否和 JSON 同步
 */
const fs = require('node:fs');
const path = require('node:path');

function render(data) {
  const viaText = { 'yt-dlp': 'yt-dlp', douyin: '内置浏览器解析 + 分块下载', kuaishou: '读分享页视频地址 + 分块下载' };
  const rows = (region) => data.platforms.filter((p) => p.region === region).map((p) =>
    `| ${p.name} | ${data.statusText[p.status]} | ${viaText[p.via] || p.via} | ${p.hosts.join('、')} | ${p.note} |`);
  const head = '| 平台 | 状态 | 下载方式 | 识别的域名 | 说明 |\n| --- | --- | --- | --- | --- |';
  return [
    '# 支持的平台',
    '',
    '> 本页由 `src/shared/platforms.json` 生成，请改 JSON 后运行 `node scripts/gen-platforms-doc.cjs`，不要手改。',
    '',
    `数据更新于 ${data.updated}；随包 yt-dlp 版本 ${data.ytDlpVersion}。`,
    '',
    '状态说明：',
    '',
    `- **${data.statusText.verified}**：在打包版里用公开视频走完 导入 → 选段 → 转写 → 导出 SRT 和 MP4。`,
    `- **${data.statusText.experimental}**：能解析到视频，但还没有在打包版里走完全流程，或只用很少几条链接验证过，可能随网站改版失效。`,
    `- **${data.statusText.login}**：匿名访问被网站拒绝，需要在「粘贴链接」里选择从浏览器读取 cookies，或导入 cookies.txt。`,
    `- **${data.statusText.unsupported}**：实测不能下载，界面会给出中文原因。`,
    '',
    '## 国内平台',
    '',
    head,
    ...rows('cn'),
    '',
    '## 境外平台',
    '',
    head,
    ...rows('global'),
    '',
    '## 其他网站',
    '',
    'yt-dlp 支持的其他网站（上千个）也可以直接粘贴链接试试，界面会显示域名；没有逐一核对。',
    '',
    '## 不会做的事',
    '',
    '- 不绕过付费墙、会员权益，不下载有 DRM 加密的内容（爱奇艺、优酷、腾讯视频的会员正片等）。',
    '- 不收集你的账号密码；需要登录时只读你自己提供的 cookies，并且只在本机使用。',
    '',
  ].join('\n');
}

const file = path.resolve(__dirname, '../docs/supported-platforms.md');
const data = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../src/shared/platforms.json'), 'utf8'));
const text = render(data);
if (process.argv.includes('--check')) {
  const cur = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : '';
  if (cur !== text) { console.error('docs/supported-platforms.md 和 platforms.json 不同步'); process.exit(1); }
  console.log('ok');
} else {
  fs.writeFileSync(file, text, 'utf8');
  console.log('wrote', file);
}
module.exports = { render };
