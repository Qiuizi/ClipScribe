import contextlib
import importlib.util
import io
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from types import SimpleNamespace


WORKER_PATH = Path(__file__).parents[1] / "resources" / "python" / "worker.py"
SPEC = importlib.util.spec_from_file_location("local_whisper_worker", WORKER_PATH)
worker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(worker)


class FakeModel:
    def transcribe(self, _path, **_options):
        def segments():
            time.sleep(0.15)
            yield SimpleNamespace(start=0.0, end=1.0, text="must not be emitted")

        return segments(), SimpleNamespace(language="en")


class WorkerCancellationTests(unittest.TestCase):
    def test_cancel_stops_before_emitting_the_next_segment(self):
        with tempfile.NamedTemporaryFile(suffix=".wav") as audio:
            cancel_event = threading.Event()
            output = io.StringIO()
            message = {"job_id": "cancel-test", "path": audio.name, "language": "en"}
            model_state = {"model": FakeModel()}

            with contextlib.redirect_stdout(output):
                task = threading.Thread(
                    target=worker.transcribe,
                    args=(message, model_state, cancel_event),
                )
                task.start()
                time.sleep(0.02)
                cancel_event.set()
                task.join(timeout=2)

            self.assertFalse(task.is_alive(), "worker did not stop after cancellation")
            events = [json.loads(line) for line in output.getvalue().splitlines()]
            self.assertEqual(events[-1]["type"], "cancelled")
            self.assertFalse(any(event["type"] == "segment" for event in events))


if __name__ == "__main__":
    unittest.main()
