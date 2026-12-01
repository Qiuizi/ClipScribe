from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import traceback
from pathlib import Path
from typing import Any


for stream in (sys.stdin, sys.stdout, sys.stderr):
    if hasattr(stream, "reconfigure"):
        stream.reconfigure(encoding="utf-8", errors="replace")

for key in ("HF_HUB_OFFLINE", "HF_DATASETS_OFFLINE", "TRANSFORMERS_OFFLINE"):
    os.environ[key] = "1"
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"

OUTPUT_LOCK = threading.Lock()


def send(message: dict[str, Any]) -> None:
    encoded = json.dumps(message, ensure_ascii=False, separators=(",", ":"))
    with OUTPUT_LOCK:
        sys.stdout.write(encoded + "\n")
        sys.stdout.flush()


def failure_message(error: BaseException, stage: str) -> str:
    if isinstance(error, FileNotFoundError):
        return "音频文件已不存在或无法访问，请重新选择文件。"
    if isinstance(error, PermissionError):
        return "无法读取音频文件，请检查文件访问权限。"
    if isinstance(error, ModuleNotFoundError):
        return "当前 Python 环境缺少 Faster-Whisper 或 PyAV 依赖，请检查设置中的 Python 路径。"
    if stage == "model":
        return "本地模型加载失败，请检查模型目录和文件完整性。"
    if stage == "audio":
        return "无法解码该音频文件，文件可能损坏或编码格式不受支持。"
    return "语音识别失败，请检查音频文件后重试。"


def probe_audio(message: dict[str, Any]) -> None:
    request_id = message.get("request_id", "")
    path = Path(str(message.get("path", "")))
    try:
        if not path.is_file():
            raise FileNotFoundError(str(path))
        import av

        with av.open(str(path), mode="r") as container:
            audio_streams = [stream for stream in container.streams if stream.type == "audio"]
            if not audio_streams:
                raise ValueError("no audio stream")
            duration = None
            if container.duration is not None:
                duration = float(container.duration) / 1_000_000
            if not duration or duration <= 0:
                durations = [
                    float(stream.duration * stream.time_base)
                    for stream in audio_streams
                    if stream.duration is not None and stream.time_base is not None
                ]
                duration = max(durations, default=0.0)
            if duration <= 0:
                raise ValueError("unknown duration")
        send(
            {
                "type": "probe_result",
                "request_id": request_id,
                "metadata": {"sizeBytes": path.stat().st_size, "durationSeconds": duration},
            }
        )
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        send(
            {
                "type": "probe_error",
                "request_id": request_id,
                "message": failure_message(error, "audio"),
            }
        )


def transcribe(
    message: dict[str, Any],
    model_state: dict[str, Any],
    cancel_event: threading.Event,
) -> None:
    job_id = str(message.get("job_id", ""))
    path = Path(str(message.get("path", "")))
    try:
        if not path.is_file():
            raise FileNotFoundError(str(path))
        if cancel_event.is_set():
            send({"type": "cancelled", "job_id": job_id})
            return

        model = model_state.get("model")
        if model is None:
            raise RuntimeError("model not loaded")
        if cancel_event.is_set():
            send({"type": "cancelled", "job_id": job_id})
            return

        send({"type": "status", "job_id": job_id, "status": "recognizing"})
        language = message.get("language")
        language = None if language in (None, "", "auto") else str(language)
        segment_iterator, info = model.transcribe(
            str(path),
            language=language,
            beam_size=5,
            condition_on_previous_text=False,
        )
        segments: list[dict[str, Any]] = []
        for index, segment in enumerate(segment_iterator):
            if cancel_event.is_set():
                send({"type": "cancelled", "job_id": job_id})
                return
            item = {"start": float(segment.start), "end": float(segment.end), "text": segment.text}
            segments.append(item)
            send({"type": "segment", "job_id": job_id, "index": index, "segment": item})

        if cancel_event.is_set():
            send({"type": "cancelled", "job_id": job_id})
        else:
            send(
                {
                    "type": "complete",
                    "job_id": job_id,
                    "segments": segments,
                    "detected_language": str(getattr(info, "language", "")),
                }
            )
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        stage = "model" if model_state.get("model") is None else "audio"
        send({"type": "error", "job_id": job_id, "message": failure_message(error, stage)})


def run(model_path: Path) -> None:
    model_state: dict[str, Any] = {"model": None}
    active: dict[str, Any] | None = None

    for line in sys.stdin:
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        command = message.get("command")
        if command == "probe":
            probe_audio(message)
        elif command == "transcribe":
            if active is not None and active["thread"].is_alive():
                send(
                    {
                        "type": "error",
                        "job_id": str(message.get("job_id", "")),
                        "message": "已有转写任务正在运行。",
                    }
                )
                continue
            if active is not None:
                active["thread"].join()
            cancel_event = threading.Event()
            if model_state.get("model") is None:
                job_id = str(message.get("job_id", ""))
                send({"type": "status", "job_id": job_id, "status": "loading_model"})
                if not model_path.is_dir() or not (model_path / "model.bin").is_file():
                    send(
                        {
                            "type": "error",
                            "job_id": job_id,
                            "message": "本地模型目录不存在或缺少模型文件，请检查模型设置。",
                        }
                    )
                    continue
                try:
                    from faster_whisper import WhisperModel

                    model_state["model"] = WhisperModel(
                        str(model_path), device="cpu", compute_type="int8"
                    )
                except Exception as error:
                    traceback.print_exc(file=sys.stderr)
                    send(
                        {
                            "type": "error",
                            "job_id": job_id,
                            "message": failure_message(error, "model"),
                        }
                    )
                    continue
            task = threading.Thread(
                target=transcribe,
                args=(message, model_state, cancel_event),
                daemon=True,
            )
            active = {"job_id": str(message.get("job_id", "")), "thread": task, "cancel": cancel_event}
            task.start()
        elif command == "cancel":
            if active is not None and active["job_id"] == str(message.get("job_id", "")):
                active["cancel"].set()
        elif command == "shutdown":
            if active is not None:
                active["cancel"].set()
                active["thread"].join(timeout=2)
            break


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-path", required=True)
    args = parser.parse_args()
    run(Path(args.model_path))
