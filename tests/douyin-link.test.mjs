import assert from 'node:assert/strict';
import test from 'node:test';
import { extractDropLinkCandidate, extractLink, isDouyinHost } from '../src/shared/douyinLink.ts';

test('extractLink parses Douyin share copy, short links, and full links', () => {
  const share = '7.08 复制打开抖音，看看【人民日报】的作品 https://v.douyin.com/iRnB6xR/ 抖音';
  const r1 = extractLink(share);
  assert.equal(r1?.kind, 'short');
  assert.equal(r1?.normalized, 'https://v.douyin.com/iRnB6xR/');

  const r2 = extractLink('https://www.douyin.com/video/7408653711063969563?modeFrom=');
  assert.equal(r2?.kind, 'video');
  assert.equal(r2?.awemeId, '7408653711063969563');

  const r3 = extractLink('https://www.douyin.com/user/abc?modal_id=7408653711063969563');
  assert.equal(r3?.kind, 'modal');
  assert.equal(r3?.awemeId, '7408653711063969563');

  const r4 = extractLink('7408653711063969563');
  assert.equal(r4?.kind, 'raw-id');
  assert.equal(r4?.awemeId, '7408653711063969563');
});

test('extractLink rejects non-Douyin hosts and spoofed URLs', () => {
  assert.equal(extractLink('https://evil.com/video/7408653711063969563'), null);
  assert.equal(extractLink('https://douyin.com.evil.com/video/7408653711063969563'), null);
  assert.equal(extractLink('https://v.douyin.com@evil.com/iRnB6xR/'), null);
  assert.equal(extractLink('javascript:alert(7408653711063969563)'), null);
  assert.equal(extractLink('https://v.douyin.com/'), null);
  assert.equal(extractLink('hello world'), null);
  assert.equal(isDouyinHost('www.douyin.com'), true);
  assert.equal(isDouyinHost('evil-douyin.com'), false);
});

test('extractDropLinkCandidate prefers text/uri-list comments-filtered over text/plain', () => {
  assert.equal(
    extractDropLinkCandidate('# comment\r\nhttps://v.douyin.com/iRnB6xR/\r\n', 'fallback text'),
    'https://v.douyin.com/iRnB6xR/'
  );
  assert.equal(
    extractDropLinkCandidate('', '3.14 复制打开抖音 https://v.douyin.com/abc123/'),
    '3.14 复制打开抖音 https://v.douyin.com/abc123/'
  );
});
