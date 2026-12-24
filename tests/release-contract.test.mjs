import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
const read=(p)=>fs.readFileSync(new URL('../'+p,import.meta.url),'utf8');
const pkg=JSON.parse(read('package.json'));
const specs=JSON.parse(read('src-tauri/tauri.conf.json'));
const lock=JSON.parse(read('package-lock.json'));
test('4.0.0 release metadata points to the Rust workspace, CLI and MCP sidecar',()=>{
 for (const version of [pkg.version, specs.version, lock.version, lock.packages[''].version]) {
  assert.equal(version,'4.0.0');
 }
 assert.equal(pkg.scripts.dist,'npm run dist:rust');
 assert.match(read('src-tauri/Cargo.toml'),/^version = "4\.0\.0"$/m);
 assert.match(read('Cargo.toml'),/^version = "4\.0\.0"$/m);
 const pack=read('scripts/package-rust-release.ps1');
 assert.match(pack,/CLIPSCRIBE_RUST_BUILD='1'/);
 assert.match(pack,/clipscribe-cli\.exe/);
 assert.match(pack,/clipscribe-mcp\.exe/);
 assert.ok(!specs.app.security.csp.includes('connect-src *'));
 assert.deepEqual(specs.app.security.assetProtocol.scope,[]);
});
test('the site and project documentation agree on the release and preserve legacy downloads',()=>{
 const required=[
  'ClipScribe-4.0.0-Windows-x64.zip',
  'https://github.com/Qiuizi/ClipScribe/releases/tag/v4.0.0',
  'https://github.com/Qiuizi/ClipScribe/releases/download/v4.0.0/SHA256SUMS.txt',
  '481032b9490efd5bf3a54b36a1d63f1b3ec2f1a18a9a0ded9c0f9c7fd50ca49d',
  'ClipScribe-3.1.0-Windows-x64.zip',
  'https://github.com/Qiuizi/ClipScribe/releases/tag/v3.1.0',
  'ClipScribe-2.0.0-Windows-x64.zip',
  '/releases/tag/v0.6.0',
 ];
 for(const file of ['README.md','site/index.html']){
  const text=read(file);
  for(const item of required) assert.ok(text.includes(item),file+' missing '+item);
 }
});
test('README points to the 4.0.0 release and keeps legacy downloads',()=>{
 const text=read('README.md');
 assert.ok(text.includes('https://github.com/Qiuizi/ClipScribe/releases/tag/v4.0.0'));
 assert.ok(text.includes('ClipScribe-4.0.0-Windows-x64.zip'));
 assert.ok(text.includes('11,398,809'));
 assert.ok(text.includes('https://github.com/Qiuizi/ClipScribe/releases/tag/v3.1.0'));
 assert.ok(text.includes('ClipScribe-3.1.0-Windows-x64.zip'));
 assert.ok(text.includes('https://github.com/Qiuizi/ClipScribe/releases/tag/v3.0.0'));
 assert.ok(text.includes('ClipScribe-3.0.0-Windows-x64.zip'));
 assert.ok(text.includes('ClipScribe-2.0.0-Windows-x64.zip'));
 assert.ok(text.includes('/releases/tag/v0.6.0'));
});
test('native dependency and checksums contracts are present',()=>{
 for(const file of ['LICENSE','licenses/whisper.cpp-MIT.txt','docs/quick-start-2.0.0.md','docs/quick-start-3.0.0.md','docs/quick-start-3.1.0.md','docs/quick-start-4.0.0.md','docs/release-notes-2.0.0.md','docs/release-notes-3.0.0.md','docs/release-notes-3.1.0.md','docs/release-notes-4.0.0.md','docs/third-party-rust-release.md'])assert.ok(read(file).trim().length>100,file);
 const pack=read('scripts/package-rust-release.ps1');
 for(const proof of ['SHA256SUMS.txt','ffmpeg','whisper-cli.exe','licenses/Rust-dependencies.txt'])assert.ok(pack.includes(proof),proof);
 assert.ok(!pack.includes("Copy-Item -LiteralPath 'resources\\ffmpeg\\ffmpeg.exe'"));
});