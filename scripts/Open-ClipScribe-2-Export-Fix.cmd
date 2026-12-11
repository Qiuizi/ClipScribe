@echo off
setlocal
set "BASE=%~dp0"
set "CLIPSCRIBE_PATCH_EXE=%BASE%win-unpacked\ClipScribe.exe"
set "CLIPSCRIBE_PREVIOUS_EXE=%BASE%..\preview\win-unpacked\ClipScribe.exe"
set "PREVIEW_MODELS=%BASE%..\..\..\ClipScribe\resources\asr\models"
if exist "%PREVIEW_MODELS%\ggml-base.bin" set "CLIPSCRIBE_MODELS_DIR=%PREVIEW_MODELS%"
if exist "%PREVIEW_MODELS%\ggml-small.bin" set "CLIPSCRIBE_MODELS_DIR=%PREVIEW_MODELS%"
if not exist "%CLIPSCRIBE_PATCH_EXE%" (
  echo ClipScribe Windows preview files were not found.
  if /i not "%~1"=="--check" pause
  exit /b 1
)
if /i "%~1"=="--check" (
  echo ClipScribe export fix is ready.
  exit /b 0
)
powershell.exe -NoProfile -Command "$old=[IO.Path]::GetFullPath($env:CLIPSCRIBE_PREVIOUS_EXE); $new=[IO.Path]::GetFullPath($env:CLIPSCRIBE_PATCH_EXE); if(Get-Process -Name ClipScribe -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq $old -or $_.Path -ieq $new }) { exit 3 }"
if errorlevel 1 (
  echo Save your project and close the other ClipScribe 2.0 Preview window, then try again.
  pause
  exit /b 1
)
start "" "%CLIPSCRIBE_PATCH_EXE%" --user-data-dir="%BASE%..\preview\profile"
