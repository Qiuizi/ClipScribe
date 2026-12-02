import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { extractMediaLink, platformLabel, platformOf, classifyYtDlpError } from '../src/shared/mediaLink.ts';
import { PLATFORMS, platformInfoById } from '../src/shared/platforms.ts';
import { candidatesFromPhoto, findPhotoNode, kuaishouPhotoId, parseInitState } from '../src/main/core/kuaishou.ts';

const raw = JSON.parse(fs.readFileSync(new URL('../src/shared/platforms.json', import.meta.url), 'utf8'));

test('platforms.json is well formed and has unique ids and hosts', () => {
  const ids = new Set();
  const hosts = new Set();
  for (const p of raw.platforms) {
    assert.ok(p.id && p.name && p.note, p.id + ' has id/name/note');
    assert.ok(['verified', 'experimental', 'login', 'unsupported'].includes(p.status), p.id + ' status');
    assert.ok(['yt-dlp', 'douyin', 'kuaishou'].includes(p.via), p.id + ' via');
    assert.ok(!ids.has(p.id), 'duplicate id ' + p.id);
    ids.add(p.id);
    for (const h of p.hosts) {
      assert.ok(!hosts.has(h), 'duplicate host ' + h);
      hosts.add(h);
    }
  }
  assert.equal(PLATFORMS.length, raw.platforms.length);
  assert.ok(raw.platforms.length >= 19);
});

test('every platform in platforms.json is recognised from its own hosts and share copy', () => {
  for (const p of raw.platforms) {
    for (const h of p.hosts) {
      assert.equal(platformOf(h), p.id, h);
      assert.equal(platformOf('www.' + h), p.id, 'www.' + h);
      const link = extractMediaLink(`分享一个视频 https://${h}/abc123?x=1 复制打开，快看`);
      assert.equal(link?.platform, p.id, 'share copy ' + h);
      assert.equal(link?.url, `https://${h}/abc123?x=1`);
      const bare = extractMediaLink(`看这个 ${h}/abc123，不错`);
      assert.equal(bare?.platform, p.id, 'bare ' + h);
    }
    assert.ok(platformLabel(p.id) === p.name);
  }
});

test('lookalike domains are not matched as a platform', () => {
  assert.equal(platformOf('box.com'), 'other');
  assert.equal(platformOf('notx.com'), 'other');
  assert.equal(platformOf('x.com.evil.example'), 'other');
  assert.equal(platformOf('evil-kuaishou.com'), 'other');
  assert.equal(extractMediaLink('https://x.com@evil.example/a'), null);
  assert.equal(extractMediaLink('box.com/abc')?.platform ?? 'none', 'none');
});

test('real-world share copy for the mainstream platforms', () => {
  const cases = [
    ['https://v.kuaishou.com/KWkLdEj 该视频来自快手，复制此链接打开【快手】直接观看！', 'kuaishou', 'https://v.kuaishou.com/KWkLdEj'],
    ['https://www.kuaishou.com/short-video/3x5pf8ia4zc76tc?authorId=3xa&streamSource=find', 'kuaishou', 'https://www.kuaishou.com/short-video/3x5pf8ia4zc76tc?authorId=3xa&streamSource=find'],
    ['http://xhslink.com/a/AbCdEf，复制本条信息，打开【小红书】App查看精彩内容！', 'xiaohongshu', 'http://xhslink.com/a/AbCdEf'],
    ['62 【一碗面的故事 - 小红书】 😆 abc 😆 https://www.xiaohongshu.com/discovery/item/6411cf99000000001300b6d9?source=webshare&xsec_token=AB1', 'xiaohongshu', 'https://www.xiaohongshu.com/discovery/item/6411cf99000000001300b6d9?source=webshare&xsec_token=AB1'],
    ['【标题】https://v.ixigua.com/iAbCdEf/ 点击链接看西瓜视频', 'ixigua', 'https://v.ixigua.com/iAbCdEf/'],
    ['分享视频 http://t.cn/A6abcDE 来自微博视频', 'weibo', 'http://t.cn/A6abcDE'],
    ['https://weibo.com/tv/show/1034:4797699866951785?from=old_pc_videoshow', 'weibo', 'https://weibo.com/tv/show/1034:4797699866951785?from=old_pc_videoshow'],
    ['https://www.zhihu.com/zvideo/1342930761977176064', 'zhihu', 'https://www.zhihu.com/zvideo/1342930761977176064'],
    ['https://v.qq.com/x/page/w0647n5294g.html', 'tencent', 'https://v.qq.com/x/page/w0647n5294g.html'],
    ['《片警宝音》预告片 https://www.iqiyi.com/v_19rqrqfwjk.html?list=19rr9hl01u 来自爱奇艺', 'iqiyi', 'https://www.iqiyi.com/v_19rqrqfwjk.html?list=19rr9hl01u'],
    ['https://v.youku.com/v_show/id_XNDMzODU1MjA=.html?s=cc11', 'youku', 'https://v.youku.com/v_show/id_XNDMzODU1MjA=.html?s=cc11'],
    ['https://www.tiktok.com/@scout2015/video/6718335390845095173', 'tiktok', 'https://www.tiktok.com/@scout2015/video/6718335390845095173'],
    ['https://vm.tiktok.com/ZMabcdEF/ look', 'tiktok', 'https://vm.tiktok.com/ZMabcdEF/'],
    ['https://x.com/NASA/status/2042756933686337713?s=20', 'twitter', 'https://x.com/NASA/status/2042756933686337713?s=20'],
    ['https://twitter.com/i/status/643211948184596480', 'twitter', 'https://twitter.com/i/status/643211948184596480'],
    ['https://www.instagram.com/reel/CgkKf5Ug_Fd/?igsh=abc', 'instagram', 'https://www.instagram.com/reel/CgkKf5Ug_Fd/?igsh=abc'],
    ['https://fb.watch/abcDEF12/', 'facebook', 'https://fb.watch/abcDEF12/'],
    ['https://www.facebook.com/reel/1098403855018285', 'facebook', 'https://www.facebook.com/reel/1098403855018285'],
    ['https://vimeo.com/56015672', 'vimeo', 'https://vimeo.com/56015672'],
    ['https://clips.twitch.tv/FaintLightGullWholeWheat', 'twitch', 'https://clips.twitch.tv/FaintLightGullWholeWheat'],
    ['https://www.reddit.com/r/videos/comments/6rrwyj/that_small_heart_attack/', 'reddit', 'https://www.reddit.com/r/videos/comments/6rrwyj/that_small_heart_attack/'],
    ['https://v.redd.it/abcd1234', 'reddit', 'https://v.redd.it/abcd1234'],
    ['https://www.dailymotion.com/video/xc1r41e', 'dailymotion', 'https://www.dailymotion.com/video/xc1r41e'],
    ['https://dai.ly/x2iuewm', 'dailymotion', 'https://dai.ly/x2iuewm'],
  ];
  for (const [text, platform, url] of cases) {
    const link = extractMediaLink(text);
    assert.equal(link?.platform, platform, text);
    assert.equal(link?.url, url, text);
  }
});

test('platform-aware Chinese errors', () => {
  const ig = classifyYtDlpError('ERROR: [Instagram] X: Instagram sent an empty media response. Check if this post is accessible in your browser without being logged-in. If it is not, then use --cookies-from-browser or --cookies', 'instagram');
  assert.equal(ig.kind, 'login');
  assert.match(ig.message, /^【Instagram】这个视频需要登录/);
  assert.equal(classifyYtDlpError('ERROR: [Ixigua] 1: Cookies (not necessarily logged in) are needed', 'ixigua').kind, 'login');
  assert.equal(classifyYtDlpError('ERROR: [Reddit] 1: Account authentication is required. Use --cookies', 'reddit').kind, 'login');
  assert.equal(classifyYtDlpError('ERROR: [vimeo] 1: The web client only works when logged-in.', 'vimeo').kind, 'login');
  assert.equal(classifyYtDlpError('ERROR: [iqiyi] Can\'t find any video', 'iqiyi').kind, 'format');
  assert.equal(classifyYtDlpError('ERROR: [youku] X: Youku server reported error -6004: abc', 'youku').kind, 'blocked');
  assert.equal(classifyYtDlpError('ERROR: [XiaoHongShu] 1: No video formats found!; please report', 'xiaohongshu').kind, 'format');
  assert.match(classifyYtDlpError('ERROR: [facebook] 1: No video found.', 'facebook').message, /^【Facebook】/);
  assert.doesNotMatch(classifyYtDlpError('ERROR: Unsupported URL: https://example.com/a').message, /^【/);
  assert.ok(platformInfoById('vimeo')?.note);
});

test('kuaishou: photo id from every URL shape', () => {
  assert.equal(kuaishouPhotoId('https://www.kuaishou.com/short-video/3x5pf8ia4zc76tc?authorId=3xa'), '3x5pf8ia4zc76tc');
  assert.equal(kuaishouPhotoId('https://v.m.chenzhongtech.com/fw/photo/3x5pf8ia4zc76tc?fid=1'), '3x5pf8ia4zc76tc');
  assert.equal(kuaishouPhotoId('https://www.kuaishou.com/photo/3xuser12345/3x5pf8ia4zc76tc'), '3x5pf8ia4zc76tc');
  assert.equal(kuaishouPhotoId('https://example.com/x?photoId=3x5pf8ia4zc76tc'), '3x5pf8ia4zc76tc');
  assert.equal(kuaishouPhotoId('https://v.kuaishou.com/KWkLdEj'), null);
  assert.equal(kuaishouPhotoId('not a url'), null);
});

test('kuaishou: reads the photo node out of INIT_STATE and ranks candidates', () => {
  const state = {
    'obfuscated.key': { x: 1 },
    'another.key': {
      photo: {
        photoId: '3x5pf8ia4zc76tc', photoType: 'VIDEO', caption: ' 标题  测试 ', userName: '人民日报', duration: 64560,
        mainMvUrls: [{ cdn: 'a', url: 'https://txmov2.a.kwimgs.com/a.mp4' }],
        manifest: { adaptationSet: [{ representation: [
          { qualityType: '720p', width: 720, height: 960, avgBitrate: 508, url: 'https://v23-3.kwaicdn.com/720.mp4', backupUrl: ['https://v23-4.kwaicdn.com/720.mp4'] },
          { qualityType: '1080p', width: 1080, height: 1440, avgBitrate: 680, url: 'https://v23-3.kwaicdn.com/1080.mp4' },
        ] }] },
      },
    },
  };
  const html = '<html><script>window.INIT_STATE = ' + JSON.stringify(state) + '</script></html>';
  const parsed = parseInitState(html);
  const photo = findPhotoNode(parsed);
  assert.equal(photo?.photoId, '3x5pf8ia4zc76tc');
  const cands = candidatesFromPhoto(photo);
  assert.equal(cands.length, 4);
  const best = [...cands].sort((a, b) => b.bitrate - a.bitrate)[0];
  assert.equal(best.url, 'https://v23-3.kwaicdn.com/1080.mp4');
  assert.equal(parseInitState('<html>no state</html>'), null);
  assert.equal(findPhotoNode({ a: { b: 1 } }), null);
});

test('docs/supported-platforms.md is generated from platforms.json', async () => {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, ['scripts/gen-platforms-doc.cjs', '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});
