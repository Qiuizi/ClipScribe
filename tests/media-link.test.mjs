import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyYtDlpError,
  extractMediaLink,
  parseYtDlpProgress,
  platformOf,
} from '../src/shared/mediaLink.ts';

test('extracts links from Bilibili, YouTube and Douyin share copy', () => {
  const bili = extractMediaLink('【中秋晚会精彩片段】 https://b23.tv/AbC123x?share_source=copy_web 复制后打开');
  assert.equal(bili?.platform, 'bilibili');
  assert.equal(bili?.url, 'https://b23.tv/AbC123x?share_source=copy_web');

  const yt = extractMediaLink('看看这个：https://youtu.be/dQw4w9WgXcQ?si=xyz。');
  assert.equal(yt?.platform, 'youtube');
  assert.equal(yt?.url, 'https://youtu.be/dQw4w9WgXcQ?si=xyz');

  const dy = extractMediaLink('7.08 复制打开抖音，看看【人民日报】的作品 https://v.douyin.com/iRnB6xR/ 抖音');
  assert.equal(dy?.platform, 'douyin');
  assert.equal(dy?.url, 'https://v.douyin.com/iRnB6xR/');

  const full = extractMediaLink('https://www.bilibili.com/video/BV1GJ411x7h7/?spm_id_from=333.1007#reply');
  assert.equal(full?.url, 'https://www.bilibili.com/video/BV1GJ411x7h7/?spm_id_from=333.1007');
});

test('strips trailing punctuation and brackets around links', () => {
  assert.equal(extractMediaLink('（https://www.youtube.com/watch?v=abc123）')?.url, 'https://www.youtube.com/watch?v=abc123');
  assert.equal(extractMediaLink('链接：https://vimeo.com/123456789，快看！')?.url, 'https://vimeo.com/123456789');
  assert.equal(extractMediaLink('see https://example.com/v/1.')?.url, 'https://example.com/v/1');
  assert.equal(extractMediaLink('"https://x.com/a/status/1"')?.url, 'https://x.com/a/status/1');
});

test('accepts scheme-less short links, bare BV ids and Douyin ids', () => {
  assert.equal(extractMediaLink('b23.tv/xyz789 快来看')?.url, 'https://b23.tv/xyz789');
  assert.equal(extractMediaLink('youtu.be/dQw4w9WgXcQ')?.platform, 'youtube');
  assert.equal(extractMediaLink('BV1GJ411x7h7')?.url, 'https://www.bilibili.com/video/BV1GJ411x7h7');
  assert.equal(extractMediaLink('7408653711063969563')?.url, 'https://www.douyin.com/video/7408653711063969563');
});

test('generic sites are allowed and labelled other', () => {
  const v = extractMediaLink('https://tube.example.org/w/76979871');
  assert.equal(v?.platform, 'other');
  assert.equal(v?.host, 'tube.example.org');
});

test('rejects spoofed, local and non-http links', () => {
  assert.equal(extractMediaLink(''), null);
  assert.equal(extractMediaLink('hello world'), null);
  assert.equal(extractMediaLink('javascript:alert(1)'), null);
  assert.equal(extractMediaLink('file:///C:/Windows/win.ini'), null);
  assert.equal(extractMediaLink('https://www.bilibili.com@evil.com/video/BV1'), null);
  assert.equal(extractMediaLink('http://localhost:8080/a.mp4'), null);
  assert.equal(extractMediaLink('http://127.0.0.1/a.mp4'), null);
  assert.equal(extractMediaLink('http://192.168.1.10/a.mp4'), null);
  assert.equal(extractMediaLink('http://10.0.0.2/a.mp4'), null);
});

test('platform detection does not trust look-alike hosts', () => {
  assert.equal(platformOf('www.bilibili.com'), 'bilibili');
  assert.equal(platformOf('m.youtube.com'), 'youtube');
  assert.equal(platformOf('www.iesdouyin.com'), 'douyin');
  assert.equal(platformOf('bilibili.com.evil.com'), 'other');
  assert.equal(platformOf('notyoutube.com'), 'other');
});

test('parses yt-dlp progress template lines', () => {
  const p = parseYtDlpProgress('CSPROG 1048576/4194304/NA/524288.5');
  assert.equal(p?.downloaded, 1048576);
  assert.equal(p?.total, 4194304);
  assert.equal(p?.percent, 25);
  const est = parseYtDlpProgress('CSPROG 500/NA/1000.0/NA');
  assert.equal(est?.total, 1000);
  assert.equal(est?.percent, 50);
  assert.equal(est?.speed, null);
  const unknown = parseYtDlpProgress('CSPROG 500/NA/NA/NA');
  assert.equal(unknown?.percent, null);
  assert.equal(parseYtDlpProgress('[download] Destination: x.mp4'), null);
});

test('classifies yt-dlp errors into Chinese messages', () => {
  const cases = [
    ["ERROR: [youtube] abc: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies", 'login'],
    ['ERROR: [BiliBili] BV1: This video is only available for registered users', 'login'],
    ['ERROR: [Douyin] 123: Fresh cookies (not necessarily logged in) are needed', 'login'],
    ['ERROR: [youtube] abc: The uploader has not made this video available in your country', 'region'],
    ['ERROR: [bilibili] 1: 抱歉您所在地区不可观看！地区限制', 'region'],
    ['ERROR: Unsupported URL: https://example.com/', 'unsupported'],
    ['ERROR: [youtube] abc: Video unavailable. This video has been removed by the uploader', 'unavailable'],
    ['ERROR: [generic] Unable to download webpage: <urlopen error [Errno 11001] getaddrinfo failed>', 'network'],
    ['ERROR: [youtube] abc: Unable to download API page: timed out', 'network'],
    ['ERROR: [youtube] abc: Requested format is not available', 'format'],
  ];
  for (const [stderr, kind] of cases) {
    const r = classifyYtDlpError('WARNING: something\n' + stderr + '\n');
    assert.equal(r.kind, kind, stderr);
    assert.ok(/[\u4e00-\u9fa5]/.test(r.message), 'message is Chinese');
    assert.ok(r.detail.length > 0);
  }
  const unknown = classifyYtDlpError('ERROR: something odd happened');
  assert.equal(unknown.kind, 'unknown');
  assert.match(unknown.message, /something odd happened/);
});
