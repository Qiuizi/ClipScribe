# ClipScribe 2.0 Preview 1

## Try it

Double-click `release\preview\Open-ClipScribe-2.cmd`. This preview keeps its own settings and drafts in `release\preview\profile`; it does not install software, modify the original checkout, or publish a GitHub release. It reuses an existing local Whisper model if available. No audio is sent to an online service by local transcription. Explicit cloud AI actions remain separate.

1. Open some media, choose **字幕 → 专注模式**, and transcribe or import SRT.
2. **跟随播放** tracks the current cue and advances pages. Search and editing deliberately stop following. **检查字幕** filters empty cues, invalid timestamps, and overlaps (ordinary shared endpoints are fine).
3. In the open cue, put the playback head and the text cursor where you want to split; choose **在播放头拆句**. Or select **合并下一句**. Each operation has its own undo step.
4. **替换** previews a literal, case-sensitive bulk change and shows the hit count. **替换全文** commits once, without re-timing cues. A blank replacement removes the matching text.
5. **导出 TXT** or **导出 SRT** saves the whole current transcript even while a search is active. Editing or caption exports do not change the original media.

A new transcription does not overwrite an existing transcript until you choose **替换为新转写**. A cancelled or empty transcription does not replace text. Pending results are only held in this session; adopt and save your project if you want to keep one. The native recognizer reports its own progress; Faster-Whisper shows its status/count rather than an estimated percentage.

## Design and verification

This is a transcript-first preview on top of the existing lossless editor, not a new decoder or a different transcription model. Source playhead lookup uses a sorted index and binary search; React sees only a change of active subtitle, and the transcript still bounds visible rows per page. Review and replace run locally. The 1.0 preview's long-transcript and async-save improvements remain in place. No claimed first-pass speech speedup or window-wide RAM reduction.

Windows validation commands:
- `npm run typecheck`, `npm test`, `npm run test:worker`, `npm run build`
- Set `CLIPSCRIBE_TEST_MODEL` to an installed Whisper .bin for the real native test.
- With the portable build unpacked under `release/preview` and `CLIPSCRIBE_MODELS_DIR` pointing to the existing model directory, run `node scripts/verify-v200-studio.cjs`.
- For the prior long-transcript performance regression, set `CLIPSCRIBE_VERIFY_EXE` to the packaged executable and run `node scripts/verify-long-transcript.cjs`. Synthetic cue tests establish editor responsiveness, not multi-hour recognition quality.
- For the established full packaged regression, set `CLIPSCRIBE_RELEASE_DIR=release/preview` then run `node scripts/verify-desktop.cjs --packaged --zh`.

This preview does not include speaker diarization, GPU model changes, resumable transcription, or a public release. Existing project format is unchanged.


### Result on the target Windows computer

- 131 Node tests (including real native Whisper) and 1 Python worker test passed; typecheck, production build and Windows x64 portable packaging passed.
- Packaged studio test: 105-second generated video; detected two overlapping subtitles, followed playback across pages and silence, previewed and reverted a global replacement, split/merged and undid a cue, and exported the whole SRT despite filtering.
- Real English WAV: progress displayed and the old transcript was preserved until adoption; undo restored it. Separately, the packaged Chinese test checked cancel/retry, real native recognition, four text formats, project/draft behavior, timeline interactions, and MP4/MP3/M4A/WAV exports.
- Packaged 10,000-cue fixture, three runs: first laid-out subtitle 77/78/99 ms (median 78 ms); 80 cue rows mounted; renderer JS heap after GC 5.51 MiB median. These are not total memory or ASR timing measurements.
- Launcher check found the versioned executable and existing local models. The preview is unsigned; no install, remote push, or public release was performed.


## 2.0.0-preview.2 — Export panel

The updated Windows launcher is `release\export-fix\Open-ClipScribe-2.cmd`. Save and close the previous 2.0 Preview window before opening this one. The patch uses the same 2.0 preview profile and existing local models; no installation is needed.

In **导出**, select one of the text formats. If there is no transcript yet, the panel offers **打开音视频**, **语音转文字** or setup guidance, plus **导入 SRT**. Recognition shows its actual stage/progress and supports cancellation. Once text is ready, **复制** and **导出文稿…** become available. An empty clip selection explains why and allows returning to **原片全文**. The audio/video lossless controls do not appear for text.

Run `node scripts/verify-export-transcript.cjs` with the installed Whisper model directory in `CLIPSCRIBE_MODELS_DIR` to verify the portable package at 248px and 320px inspector widths. This uses a real spoken WAV fixture and verifies that the SRT is saved.
