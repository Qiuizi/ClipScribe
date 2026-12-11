@echo off
setlocal
set "BASE=%~dp0"
set "PREVIEW_MODELS=%BASE%..\..\..\ClipScribe\resources\asr\models"
if exist "%PREVIEW_MODELS%\ggml-base.bin" set "CLIPSCRIBE_MODELS_DIR=%PREVIEW_MODELS%"
if exist "%PREVIEW_MODELS%\ggml-small.bin" set "CLIPSCRIBE_MODELS_DIR=%PREVIEW_MODELS%"
if not exist "%BASE%win-unpacked\ClipScribe.exe" (
  echo ClipScribe 2.0 Preview files were not found.
  if /i not "%~1"=="--check" pause
  exit /b 1
)
if /i "%~1"=="--check" (
  echo ClipScribe 2.0 Preview executable is ready.
  if defined CLIPSCRIBE_MODELS_DIR echo Existing local models found.
  exit /b 0
)
start "" "%BASE%win-unpacked\ClipScribe.exe" --user-data-dir="%BASE%profile"
