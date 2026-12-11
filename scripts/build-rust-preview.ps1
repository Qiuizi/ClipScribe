[CmdletBinding()]
param()
$ErrorActionPreference='Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
function Check-Native([string]$stage) { if($LASTEXITCODE -ne 0){ throw "$stage failed ($LASTEXITCODE)" } }
npm run typecheck
Check-Native 'React typecheck'
$previousRustBuild = $env:CLIPSCRIBE_RUST_BUILD
try {
    $env:CLIPSCRIBE_RUST_BUILD='1'
    npm run build:renderer
    Check-Native 'React production build'
} finally {
    $env:CLIPSCRIBE_RUST_BUILD=$previousRustBuild
}
if (Select-String -LiteralPath 'dist/renderer/index.html' -SimpleMatch 'Content-Security-Policy' -Quiet) {
    throw 'The Electron HTML CSP must not be embedded in a Tauri build.'
}
cargo test --manifest-path clip-core/Cargo.toml --locked
Check-Native 'Rust core tests'
cargo build --manifest-path src-tauri/Cargo.toml --release --locked
Check-Native 'Tauri release build'
$dest=Join-Path (Get-Location) 'release\rust-preview'
New-Item -ItemType Directory -Force (Join-Path $dest 'resources\asr'),(Join-Path $dest 'resources\ffmpeg') | Out-Null
Copy-Item -LiteralPath 'src-tauri\target\release\clipscribe-rust.exe' -Destination (Join-Path $dest 'ClipScribe-Rust.exe')
Copy-Item -LiteralPath 'resources\ffmpeg\ffmpeg.exe' -Destination (Join-Path $dest 'resources\ffmpeg')
$engineFiles=@('whisper-cli.exe','whisper.dll','ggml.dll','ggml-base.dll','ggml-cpu.dll')
foreach($f in $engineFiles){Copy-Item -LiteralPath (Join-Path 'resources\asr' $f) -Destination (Join-Path $dest 'resources\asr')}
Copy-Item -LiteralPath 'licenses','THIRD_PARTY_NOTICES.md','LICENSE' -Destination $dest -Recurse -Force
$launcher=@'
@echo off
setlocal
set "BASE=%~dp0"
set "MODELS=%BASE%..\..\..\ClipScribe\resources\asr\models"
if exist "%MODELS%\ggml-base.bin" set "CLIPSCRIBE_MODELS_DIR=%MODELS%"
if exist "%MODELS%\ggml-small.bin" set "CLIPSCRIBE_MODELS_DIR=%MODELS%"
set "CLIPSCRIBE_RUST_PROFILE=%BASE%profile"
start "" "%BASE%ClipScribe-Rust.exe"
'@
[IO.File]::WriteAllText((Join-Path $dest 'Open-ClipScribe-Rust.cmd'),$launcher.Replace([string]([char]13+[string][char]10),[string][char]10).Replace([string][char]10,[Environment]::NewLine),[Text.ASCIIEncoding]::new())
Get-Item -LiteralPath (Join-Path $dest 'ClipScribe-Rust.exe') | Select-Object Name,Length,FullName
