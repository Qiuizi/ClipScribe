import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const site = fs.readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');

const setup = 'https://github.com/Qiuizi/ClipScribe/releases/download/v0.6.0/ClipScribe-Setup-0.6.0.exe';
const release = 'https://github.com/Qiuizi/ClipScribe/releases/tag/v0.6.0';
const repo = 'https://github.com/Qiuizi/ClipScribe';

test('local preview remains isolated while public download links stay on 0.6.0', () => {
  assert.match(pkg.version, /^2\.0\.0-preview\.\d+$/);
  assert.equal(pkg.build.appId, 'cn.qiuizi.clipscribe.preview2');
  assert.equal(pkg.productName, 'ClipScribe Preview');
  assert.equal(pkg.build.productName, pkg.productName);
  assert.equal(pkg.build.nsis.shortcutName, pkg.productName);
  assert.equal(pkg.build.nsis.artifactName, 'ClipScribe-Setup-${version}.exe');
  assert.equal(pkg.build.win.icon, 'build/icon.ico');
  assert.equal(pkg.build.nsis.installerIcon, 'build/icon.ico');
  assert.equal(pkg.build.nsis.uninstallerIcon, 'build/icon.ico');
  assert.equal(pkg.build.nsis.installerHeaderIcon, 'build/icon.ico');
  for (const text of [readme, site]) {
    assert.ok(text.includes(setup), setup);
    assert.ok(text.includes(release), release);
    assert.ok(text.includes(repo));
  }
});

test('marketing screenshots and icon masters exist', () => {
  for (const name of ['darkroom-import.png', 'darkroom-select.png', 'darkroom-export.png', 'darkroom-hero.png', 'darkroom-edit.png', 'darkroom-link.png', 'hero-v040.png']) {
    const file = new URL('../site/screenshots/' + name, import.meta.url);
    assert.ok(fs.statSync(file).size > 1000, name);
  }
  assert.ok(fs.statSync(new URL('../build/icons/icon.svg', import.meta.url)).size > 50);
  assert.ok(fs.statSync(new URL('../build/icons/icon-small.svg', import.meta.url)).size > 50);
  assert.ok(fs.statSync(new URL('../build/icon.ico', import.meta.url)).size > 1000);
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) {
    assert.ok(fs.statSync(new URL(`../build/icons/icon-${size}.png`, import.meta.url)).size > 50, String(size));
  }
});

test('license files exist and ship in the installer', () => {
  for (const f of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'licenses/GPL-3.0.txt', 'licenses/whisper.cpp-MIT.txt']) {
    assert.ok(fs.statSync(new URL('../' + f, import.meta.url)).size > 500, f);
  }
  const targets = pkg.build.extraResources.map((r) => r.to);
  assert.ok(targets.includes('licenses') && targets.includes('licenses/THIRD_PARTY_NOTICES.md'));
  assert.ok(fs.readFileSync(new URL('../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8').includes('GPL'));
  assert.ok(readme.includes('THIRD_PARTY_NOTICES.md'));
});

test('yt-dlp ships as an extra resource with its licenses and notice', () => {
  const ytdlp = pkg.build.extraResources.find((r) => r.to === 'yt-dlp');
  assert.ok(ytdlp && ytdlp.from === 'resources/yt-dlp', 'yt-dlp extraResources entry');
  assert.ok(pkg.build.files.includes('!resources/yt-dlp/**'), 'not duplicated inside app.asar');
  assert.ok(fs.statSync(new URL('../resources/yt-dlp/yt-dlp.exe', import.meta.url)).size > 1_000_000);
  for (const f of ['licenses/yt-dlp-Unlicense.txt', 'licenses/yt-dlp-THIRD_PARTY_LICENSES.txt']) {
    assert.ok(fs.statSync(new URL('../' + f, import.meta.url)).size > 500, f);
  }
  const notices = fs.readFileSync(new URL('../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8');
  assert.ok(notices.includes('yt-dlp') && notices.includes('Unlicense'));
});
