import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const site = fs.readFileSync(new URL('../site/index.html', import.meta.url), 'utf8');

const setup = 'https://github.com/Qiuizi/ClipScribe/releases/download/v1.0.0/ClipScribe-Setup-1.0.0.exe';
const release = 'https://github.com/Qiuizi/ClipScribe/releases/tag/v1.0.0';
const repo = 'https://github.com/Qiuizi/ClipScribe';

test('1.0.0 installer name is stable across package, readme and site', () => {
  assert.equal(pkg.version, '1.0.0');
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
  for (const name of ['import.png', 'select.png', 'export.png', 'hero.png']) {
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
