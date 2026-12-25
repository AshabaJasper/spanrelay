"""Record one run: start the service, send it requests, break it for a while, stop it.

    python -m service.record

Writes recordings/run.otlp.jsonl.gz (every span) and recordings/run.meta.json (what was
done and when). The service listens on 127.0.0.1 only and stops when the run ends.
"""

import argparse
import asyncio
import base64
import gzip
import hashlib
import json
import platform
import random
import tempfile
import threading
import time
import zlib
from collections import Counter
from importlib.metadata import version
from pathlib import Path

import httpx
import uvicorn
from opentelemetry.sdk.trace.export import BatchSpanProcessor

from service.app import KEYWORDS, RECOGNITION_LIMIT_SECONDS, create_app
from service.otlp_json import OtlpJsonFileExporter

RECORDINGS = Path(__file__).parent.parent / "recordings"


def make_document(rng: random.Random) -> dict:
    """An invented page of text. It contains no real document data."""
    label = rng.choice(list(KEYWORDS))
    words = rng.choices([*KEYWORDS[label], "the", "of", "and", "page", "number"], k=120)
    page = zlib.compress(" ".join(words).encode())
    return {
        "content": base64.b64encode(page).decode(),
        "sha256": hashlib.sha256(page).hexdigest(),
    }


def arrival_times(rng: random.Random, seconds: float, per_second: float) -> list[float]:
    """Random arrivals at a steady average rate (a Poisson process)."""
    times, now = [], rng.expovariate(per_second)
    while now < seconds:
        times.append(now)
        now += rng.expovariate(per_second)
    return times


async def send_load(url: str, args: argparse.Namespace) -> dict:
    rng = random.Random(args.seed)
    statuses: Counter[int] = Counter()
    fault_times: dict[str, int] = {}
    limits = httpx.Limits(max_connections=None, max_keepalive_connections=50)
    async with httpx.AsyncClient(base_url=url, timeout=30, limits=limits) as client:
        start = time.perf_counter()

        async def at(seconds: float) -> None:
            await asyncio.sleep(max(0, start + seconds - time.perf_counter()))

        async def send(when: float, document: dict) -> None:
            # Each request leaves on schedule even if earlier ones are still waiting. Real
            # visitors do the same, so a slow service cannot hide by slowing the test down.
            await at(when)
            response = await client.post("/documents", json=document)
            statuses[response.status_code] += 1

        async def switch_fault(when: float, on: bool) -> None:
            await at(when)
            (await client.post("/fault", json={"on": on})).raise_for_status()
            fault_times["on" if on else "off"] = time.time_ns() // 1_000_000

        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(switch_fault(args.fault_from, True))
            tasks.create_task(switch_fault(args.fault_to, False))
            for when in arrival_times(rng, args.seconds, args.rate):
                tasks.create_task(send(when, make_document(rng)))
    return {
        "faultOnUnixMs": fault_times["on"],
        "faultOffUnixMs": fault_times["off"],
        "responses": {str(status): count for status, count in sorted(statuses.items())},
    }


def record(args: argparse.Namespace) -> dict:
    """Run the service in a thread, send the load over HTTP, and return what happened."""
    args.output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as folder:
        spans_file = Path(folder) / "spans.jsonl"
        app = create_app(BatchSpanProcessor(OtlpJsonFileExporter(spans_file)), args.seed)
        server = uvicorn.Server(
            uvicorn.Config(app, host="127.0.0.1", port=args.port, log_level="warning")
        )
        thread = threading.Thread(target=server.run)
        thread.start()
        try:
            while not server.started:
                if not thread.is_alive():
                    raise RuntimeError(f"The service did not start. Is port {args.port} in use?")
                time.sleep(0.05)
            outcome = asyncio.run(send_load(f"http://127.0.0.1:{args.port}", args))
        finally:
            server.should_exit = True
            thread.join()
        # mtime=0 keeps the compressed file identical for identical spans.
        packed = gzip.compress(spans_file.read_bytes(), 9, mtime=0)
    (args.output / "run.otlp.jsonl.gz").write_bytes(packed)
    meta = {
        "seconds": args.seconds,
        "requestsPerSecond": args.rate,
        "seed": args.seed,
        "recognitionLimitSeconds": RECOGNITION_LIMIT_SECONDS,
        **outcome,
        "python": platform.python_version(),
        "system": f"{platform.system()} {platform.release()}",
        "opentelemetrySdk": version("opentelemetry-sdk"),
    }
    text = json.dumps(meta, indent=2) + "\n"
    (args.output / "run.meta.json").write_text(text, encoding="utf-8", newline="\n")
    return meta


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--seconds", type=float, default=480)
    parser.add_argument("--rate", type=float, default=6.5, help="average requests per second")
    parser.add_argument("--fault-from", type=float, default=180, help="seconds into the run")
    parser.add_argument("--fault-to", type=float, default=300, help="seconds into the run")
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--port", type=int, default=4175)
    parser.add_argument("--output", type=Path, default=RECORDINGS)
    args = parser.parse_args(argv)
    if not 0 <= args.fault_from < args.fault_to <= args.seconds:
        parser.error("the fault must open before it closes, inside the run")
    return args


if __name__ == "__main__":
    print(json.dumps(record(parse_args()), indent=2))
