import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
const read=(p)=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
const pkg=JSON.parse(read('package.json'));
const specs=JSON.parse(read('src-tauri/tauri.conf.json'));
const release='https://github.com/Qiuizi/ClipScribe/releases/tag/v2.0.0';
const zip='ClipScribe-2.0.0-Windows-x64.zip';
test('3.1.0 release metadata points to the Rust workspace and MCP sidecar',()=>{
 assert.equal(pkg.version,'3.1.0');
 assert.equal(specs.version,pkg.version);
 const lock=JSON.parse(read('package-lock.json'));
 assert.equal(lock.version,'3.1.0');
 assert.equal(lock.packages[''].version,'3.1.0');
 assert.equal(pkg.scripts.dist,'npm run dist:rust');
 assert.match(read('src-tauri/Cargo.toml'),/^version = "3\.1\.0"$/m);
 assert.match(read('scripts/package-rust-release.ps1'),/CLIPSCRIBE_RUST_BUILD='1'/);
 assert.match(read('scripts/package-rust-release.ps1'),/clipscribe-mcp/);
 assert.ok(!specs.app.security.csp.includes('connect-src *'));
 assert.deepEqual(specs.app.security.assetProtocol.scope,[]);
});
test('the site and project documentation agree on the release and preserve legacy downloads',()=>{
 for(const file of ['README.md','site/index.html']){
  const text=read(file);
  assert.ok(text.includes('ClipScribe-3.1.0-Windows-x64.zip'),file);
  assert.ok(text.includes('https://github.com/Qiuizi/ClipScribe/releases/tag/v3.1.0'),file);
  assert.ok(text.includes('ClipScribe-2.0.0-Windows-x64.zip'),file);
  assert.ok(text.includes('/releases/tag/v0.6.0'),file);
  assert.ok(text.includes(release)||text.includes('/releases/download/v2.0.0/')||text.includes('https://github.com/Qiuizi/ClipScribe/releases/tag/v2.0.0'),file);
 }
});
test('README points to the 3.1.0 release and keeps legacy downloads',()=>{
 const text=read('README.md');
 assert.ok(text.includes('https://github.com/Qiuizi/ClipScribe/releases/tag/v3.1.0'));
 assert.ok(text.includes('ClipScribe-3.1.0-Windows-x64.zip'));
 assert.ok(text.includes('https://github.com/Qiuizi/ClipScribe/releases/tag/v3.0.0'));
 assert.ok(text.includes('ClipScribe-3.0.0-Windows-x64.zip'));
 assert.ok(text.includes('ClipScribe-2.0.0-Windows-x64.zip'));
 assert.ok(text.includes('/releases/tag/v0.6.0'));
});
test('native dependency and checksums contracts are present',()=>{
 for(const file of ['LICENSE','licenses/whisper.cpp-MIT.txt','docs/quick-start-2.0.0.md','docs/quick-start-3.0.0.md','docs/quick-start-3.1.0.md','docs/release-notes-2.0.0.md','docs/release-notes-3.0.0.md','docs/release-notes-3.1.0.md','docs/third-party-rust-release.md'])assert.ok(read(file).trim().length>100,file);
 const pack=read('scripts/package-rust-release.ps1');
 for(const proof of ['SHA256SUMS.txt','ffmpeg','whisper-cli.exe','licenses/Rust-dependencies.txt'])assert.ok(pack.includes(proof),proof);
 assert.ok(!pack.includes("Copy-Item -LiteralPath 'resources\\ffmpeg\\ffmpeg.exe'"));
});
