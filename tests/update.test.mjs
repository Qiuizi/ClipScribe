import assert from 'node:assert/strict';
import test from 'node:test';
import { compareVersions, isReleaseUrl, parseVersion, readLatestRelease } from '../src/shared/update.ts';

test('version parsing and comparison', () => {
  assert.deepEqual(parseVersion('v0.5.0')?.nums, [0, 5, 0]);
  assert.equal(parseVersion('latest'), null);
  assert.equal(compareVersions('0.6.0', '0.5.0'), 1);
  assert.equal(compareVersions('0.5.0', '0.5.0'), 0);
  assert.equal(compareVersions('0.4.9', '0.5.0'), -1);
  assert.equal(compareVersions('0.10.0', '0.9.0'), 1, 'numeric, not lexical');
  assert.equal(compareVersions('1.0.0', '1.0.0-beta.1'), 1, 'release is newer than its pre-release');
  assert.equal(compareVersions('garbage', '0.5.0'), 0, 'unparseable never prompts');
});

test('readLatestRelease: newer / same / older / malformed / draft / prerelease', () => {
  const rel = (o) => ({ tag_name: 'v0.6.0', html_url: 'https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0', name: 'ClipScribe 0.6.0', ...o });
  const a = readLatestRelease(rel(), '0.5.0');
  assert.equal(a?.newer, true);
  assert.equal(a?.latest, '0.6.0');
  assert.equal(a?.url, 'https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0');
  assert.equal(readLatestRelease(rel(), '0.6.0')?.newer, false);
  assert.equal(readLatestRelease(rel(), '0.7.0')?.newer, false);
  assert.equal(readLatestRelease(rel({ draft: true }), '0.5.0'), null);
  assert.equal(readLatestRelease(rel({ prerelease: true }), '0.5.0'), null);
  assert.equal(readLatestRelease(rel({ tag_name: 'nightly' }), '0.5.0'), null);
  assert.equal(readLatestRelease(null, '0.5.0'), null);
  assert.equal(readLatestRelease('x', '0.5.0'), null);
  assert.equal(readLatestRelease({}, '0.5.0'), null);
});

test('a hostile html_url is replaced by this repo’s own release page', () => {
  const r = readLatestRelease({ tag_name: 'v0.6.0', html_url: 'https://evil.example/download.exe' }, '0.5.0');
  assert.equal(r?.url, 'https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0');
});

test('isReleaseUrl only allows this repo’s releases pages', () => {
  assert.ok(isReleaseUrl('https://github.com/Qiuizi/ClipScribe/releases'));
  assert.ok(isReleaseUrl('https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0'));
  for (const bad of ['https://github.com/Qiuizi/ClipScribe/releases-evil', 'https://github.com/Qiuizi/Other/releases', 'http://github.com/Qiuizi/ClipScribe/releases', 'file:///c:/x.exe', 'javascript:1', '', null, 5, 'https://github.com/Qiuizi/ClipScribe/releases/ x'])
    assert.ok(!isReleaseUrl(bad), String(bad));
});
