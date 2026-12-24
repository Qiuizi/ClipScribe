[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
function Check-Native([string]$stage) { if($LASTEXITCODE -ne 0){ throw "$stage failed ($LASTEXITCODE)" } }
npm run typecheck
Check-Native 'React typecheck'
$previousRustBuild=$env:CLIPSCRIBE_RUST_BUILD
try {
    $env:CLIPSCRIBE_RUST_BUILD='1'
    npm run build:renderer
    Check-Native 'React production build'
} finally { $env:CLIPSCRIBE_RUST_BUILD=$previousRustBuild }
if (Select-String -LiteralPath 'dist/renderer/index.html' -SimpleMatch 'Content-Security-Policy' -Quiet) {
    throw 'Electron CSP still present in Rust shell'
}
if (Test-Path -LiteralPath 'resources\ffmpeg\ffmpeg.exe') {
    $env:CLIPSCRIBE_TEST_FFMPEG=(Resolve-Path -LiteralPath 'resources\ffmpeg\ffmpeg.exe').Path
}
cargo test --workspace --locked
Check-Native 'Rust workspace tests'
cargo build --manifest-path src-tauri/Cargo.toml --release --locked
Check-Native 'Windows release build (ClipScribe)'
cargo build --release --locked -p clipscribe-mcp
Check-Native 'Windows release build (clipscribe-mcp)'
cargo build --release --locked -p clipscribe-app --bin clipscribe
Check-Native 'Windows release build (clipscribe CLI)'
$root = (Get-Location).Path
$version = (Get-Content -LiteralPath src-tauri/tauri.conf.json -Raw | ConvertFrom-Json).version
if($version -notmatch '^\d+\.\d+\.\d+$'){ throw "Unexpected version $version" }
$pkgVersion = (Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json).version
if($pkgVersion -ne $version){ throw "package.json version $pkgVersion does not match tauri.conf.json $version" }
if(-not (Select-String -LiteralPath 'src-tauri/Cargo.toml' -Pattern "^version = `"$([regex]::Escape($version))`"$" -Quiet)){ throw "src-tauri/Cargo.toml version does not match $version" }
$quickStart = "docs/quick-start-$version.md"
$releaseNotes = "docs/release-notes-$version.md"
if(-not (Test-Path -LiteralPath $quickStart)){ throw "Missing $quickStart" }
if(-not (Test-Path -LiteralPath $releaseNotes)){ throw "Missing $releaseNotes" }
$base = Join-Path $root ('release\staged-'+[DateTime]::Now.ToString('yyyyMMdd-HHmmss'))
$label = "ClipScribe-$version-Windows-x64"
$out = Join-Path $base $label
$zip = Join-Path $base "$label.zip"
New-Item -ItemType Directory -Path (Join-Path $out 'resources\asr'),(Join-Path $out 'resources\ffmpeg'),(Join-Path $out 'licenses') -Force | Out-Null
Copy-Item -LiteralPath 'target\release\clipscribe-rust.exe' -Destination (Join-Path $out 'ClipScribe.exe')
Copy-Item -LiteralPath 'target\release\clipscribe-mcp.exe' -Destination (Join-Path $out 'clipscribe-mcp.exe')
Copy-Item -LiteralPath 'target\release\clipscribe.exe' -Destination (Join-Path $out 'clipscribe-cli.exe')
foreach($f in @('whisper-cli.exe','whisper.dll','ggml.dll','ggml-base.dll','ggml-cpu.dll')){
    $src = Join-Path 'resources\asr' $f
    if(Test-Path -LiteralPath $src){ Copy-Item -LiteralPath $src -Destination (Join-Path $out 'resources\asr') }
}
Copy-Item -LiteralPath 'LICENSE','README.md',$quickStart,$releaseNotes,'docs/AI-AND-MCP.md','docs/third-party-rust-release.md' -Destination $out
Copy-Item -LiteralPath 'licenses\whisper.cpp-MIT.txt' -Destination (Join-Path $out 'licenses')
$r = cargo metadata --manifest-path src-tauri/Cargo.toml --locked --format-version 1 --filter-platform x86_64-pc-windows-msvc
Check-Native 'Rust dependency metadata'
$manifest = ($r -join '') | ConvertFrom-Json -Depth 100
$manifest.packages | Sort-Object name,version | ForEach-Object {
    $item=$_
    $licenseFolder=Join-Path (Join-Path $out 'licenses') "$($item.name)-$($item.version)"
    $authors = $item.authors -join ', '
    "$($item.name) $($item.version) | $($item.license) | $authors | $($item.repository)"
    if(!$item.source){return}
    $packageDir=Split-Path -Parent $item.manifest_path
    $names=Get-ChildItem -LiteralPath $packageDir -File | Where-Object {$_.Name -match '(?i)^(COPYING|COPYRIGHT|NOTICE|LICEN[CS]E)'}
    foreach($file in $names){
        New-Item -ItemType Directory -Force -Path $licenseFolder | Out-Null
        Copy-Item -LiteralPath $file.FullName -Destination $licenseFolder
    }
    if($item.license_file){
        $licensed=Join-Path $packageDir $item.license_file
        if(Test-Path -LiteralPath $licensed -PathType Leaf){
            New-Item -ItemType Directory -Force -Path $licenseFolder | Out-Null
            Copy-Item -LiteralPath $licensed -Destination $licenseFolder -Force
        }
    }
} | Set-Content -LiteralPath (Join-Path $out 'licenses/Rust-dependencies.txt') -Encoding utf8
foreach($mod in @('react','react-dom','zustand','lucide-react','tailwindcss')){
    $dir=Join-Path $root "node_modules/$mod"
    if(!(Test-Path -LiteralPath $dir)){continue}
    $t=Join-Path (Join-Path $out 'licenses') $mod
    New-Item -ItemType Directory -Force -Path $t | Out-Null
    Get-ChildItem -LiteralPath $dir -File | Where-Object {$_.Name -match '(?i)^(LICEN[CS]E|NOTICE)'} | ForEach-Object {Copy-Item -LiteralPath $_.FullName -Destination $t}
}
$launcher=@"
@echo off
setlocal
set "BASE=%~dp0"
set "CLIPSCRIBE_RUST_PROFILE=%BASE%profile"
set "WEBVIEW2_USER_DATA_FOLDER=%BASE%profile\webview"
if exist "%BASE%models\ggml-base.bin" set "CLIPSCRIBE_MODELS_DIR=%BASE%models"
if exist "%BASE%models\ggml-small.bin" set "CLIPSCRIBE_MODELS_DIR=%BASE%models"
if exist "%BASE%models\ggml-tiny.bin" set "CLIPSCRIBE_MODELS_DIR=%BASE%models"
start "" "%BASE%ClipScribe.exe"
"@
$crlf=[string][char]13+[char]10
[IO.File]::WriteAllText((Join-Path $out 'Open-ClipScribe.cmd'), $launcher.Replace($crlf,[string][char]10).Replace([string][char]10,$crlf), [Text.ASCIIEncoding]::new())
Set-Content -LiteralPath (Join-Path $out 'resources/ffmpeg/PLACE-FFMPEG-HERE.txt') -Value "If FFmpeg is not in PATH, place ffmpeg.exe in this folder. See quick-start-$version.md." -Encoding ascii
Compress-Archive -LiteralPath $out -DestinationPath $zip -CompressionLevel Optimal
Add-Type -AssemblyName System.IO.Compression
$stream=[IO.File]::OpenRead($zip)
try{
    $archive=[IO.Compression.ZipArchive]::new($stream)
    $files=$archive.Entries.FullName
    if(-not ($files -match '[/\\]ClipScribe\.exe$') -or -not ($files -match '[/\\]Open-ClipScribe\.cmd$')){throw 'Missing portable executable or launcher'}
    if(-not ($files -match '[/\\]clipscribe-cli\.exe$')){throw 'Missing clipscribe CLI executable'}
    if(-not ($files -match '[/\\]ClipScribe\.exe$')){throw 'Missing desktop executable'}
    if(-not ($files -match '[/\\]clipscribe-mcp\.exe$')){throw 'Missing MCP sidecar'}
    if($files -match '(?i)(^|[/\\])(ffmpeg\.exe|yt-dlp\.exe|ggml-.*\.bin|profile)([/\\]|$)'){throw 'Unexpected external runtime, model or profile in deliverable'}
    $archive.Dispose()
} finally {$stream.Dispose()}
$hash=(Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText((Join-Path $base 'SHA256SUMS.txt'), "$hash  $label.zip" + [Environment]::NewLine,[Text.ASCIIEncoding]::new())
Get-Item -LiteralPath $zip | Format-List FullName,Length
Write-Output 'Staged and verified package manifest; real desktop smoke is a separate release gate.'