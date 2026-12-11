# ClipScribe Rust Preview

Separate Windows portable build from 2.0; no changes to existing Electron installs or profiles. Build with `scripts/build-rust-preview.ps1` after installing the existing UI dependencies and Rust/MSVC. Launch `release/rust-preview/Open-ClipScribe-Rust.cmd`. The launcher uses its own profile and can reuse already-present Whisper models.

## Verification

On the target 200% DPI Windows machine, the packaged Rust desktop opened a real file with the native picker, loaded the WAV through Tauri's scoped asset protocol and WebView2, transcribed through native Whisper, cancelled and retried the operation, and saved non-empty SRT via the native save dialog. Core tests and React build also passed. The Windows workflow is in `scripts/verify-rust-desktop.cjs`; set `CLIPSCRIBE_MODELS_DIR` before running it. Its debug switch is process-scoped to a disposable test profile and not in the portable launcher.

The portable app occupied 92.4 MiB before any user profile/model download; the existing full Electron preview occupied 498.1 MiB under the same folder-size measurement. This is not feature parity: online import, cloud AI, thumbnails and smart lossless export are not migrated. It is not a recognition-speed benchmark; the speech inference engine is still whisper.cpp.

The Rust frontend Vite build strips the Electron HTML CSP only for the Tauri bundle, which applies its own restrictive CSP and per-file asset grants. The Electron build retains its original HTML policy.
