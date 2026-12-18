"""Measure marker lookup only on a sparse fixture, never a real user profile."""
import json
from pathlib import Path
from statistics import median
import tempfile
from time import perf_counter_ns

from launcher import workspace


def measure(size=128 * 1024**2, rounds=7):
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        binary, image, hint = root / "chrome.exe", root / "chrome.dll", root / "offsets"
        binary.touch()
        with image.open("wb") as stream:
            stream.truncate(size)
            for i, key in enumerate(workspace.NATIVE_MARKERS, 1):
                stream.seek(size * i // 5)
                stream.write(key)
        workspace.capabilities(binary, "win32", hint=hint)
        timings = {"scan": [], "recheck": []}
        for i in range(rounds):
            for label in (list(timings) if i % 2 else reversed(timings)):
                start = perf_counter_ns()
                workspace.capabilities(binary, "win32", hint=hint if label == "recheck" else None)
                timings[label].append(round((perf_counter_ns() - start) / 1e6, 4))
        return dict(scope="synthetic native marker lookup only", image_bytes=size, samples_ms=timings,
                    median_ms={name: median(values) for name, values in timings.items()})


if __name__ == "__main__":
    print(json.dumps(measure(), indent=2))
