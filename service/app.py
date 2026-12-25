"""A small document service in which every step is an OpenTelemetry span.

    POST /documents
      receive document     decode the upload and check its fingerprint
      extract text
        prepare page       unpack the page
        recognise text     read the text, with a time limit   <- the fault goes here
      classify document    choose a label from the words
      store result         save the label in SQLite

Each step does a little real work and then waits. The wait stands in for the disk,
network or text-recognition engine that a production service would be waiting for.
"""

import asyncio
import base64
import hashlib
import random
import sqlite3
import zlib
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import SpanProcessor, TracerProvider
from opentelemetry.trace import SpanKind, Status, StatusCode
from pydantic import BaseModel

RECOGNITION_LIMIT_SECONDS = 1.0

KEYWORDS = {
    "invoice": {"invoice", "total", "due", "payment"},
    "contract": {"agreement", "party", "terms", "signed"},
    "letter": {"dear", "regards", "sincerely", "writing"},
}


class Document(BaseModel):
    content: str  # The page: text, compressed with zlib, then base64.
    sha256: str


class Fault(BaseModel):
    on: bool


def classify(text: str) -> str:
    """Pick the label that shares the most words with the text."""
    words = set(text.lower().split())
    return max(KEYWORDS, key=lambda label: len(KEYWORDS[label] & words))


def recognition_seconds(rng: random.Random, fault_on: bool) -> float:
    """How long the stand-in recognition engine needs for one page."""
    if fault_on:
        return rng.lognormvariate(-0.22, 0.4)  # Median 0.8 s, with a long tail.
    return rng.uniform(0.09, 0.17)


def create_app(span_processor: SpanProcessor, seed: int = 1) -> FastAPI:
    provider = TracerProvider(resource=Resource.create({"service.name": "document-service"}))
    provider.add_span_processor(span_processor)
    tracer = provider.get_tracer("spanrelay.service")
    rng = random.Random(seed)
    database = sqlite3.connect(":memory:", check_same_thread=False)
    database.execute("CREATE TABLE results (sha256 TEXT, label TEXT)")

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        yield
        provider.shutdown()  # Writes the spans that are still waiting in memory.
        database.close()

    app = FastAPI(lifespan=lifespan)
    app.state.fault_on = False

    def step(name: str, **options):
        # The current span becomes the parent, so nested steps form a tree. A step that
        # raises is marked as failed. The stack trace is left out because it holds file paths.
        return tracer.start_as_current_span(name, record_exception=False, **options)

    async def wait_between(low: float, high: float) -> None:
        await asyncio.sleep(rng.uniform(low, high))

    async def receive(document: Document) -> bytes:
        with step("receive document"):
            page = base64.b64decode(document.content)
            if hashlib.sha256(page).hexdigest() != document.sha256:
                raise ValueError("The fingerprint does not match the content")
            await wait_between(0.010, 0.025)
            return page

    async def extract_text(page: bytes) -> str:
        with step("extract text"):
            with step("prepare page"):
                raw = zlib.decompress(page)
                await wait_between(0.025, 0.050)
            with step("recognise text") as span:
                span.set_attribute("time_limit_seconds", RECOGNITION_LIMIT_SECONDS)
                async with asyncio.timeout(RECOGNITION_LIMIT_SECONDS):
                    await asyncio.sleep(recognition_seconds(rng, app.state.fault_on))
                return raw.decode("utf-8")

    async def classify_document(text: str) -> str:
        with step("classify document") as span:
            label = classify(text)
            span.set_attribute("label", label)
            await wait_between(0.015, 0.035)
            return label

    async def store(sha256: str, label: str) -> None:
        with step("store result"):
            with database:
                database.execute("INSERT INTO results VALUES (?, ?)", (sha256, label))
            await wait_between(0.010, 0.030)

    @app.post("/documents")
    async def process(document: Document):
        with step("POST /documents", kind=SpanKind.SERVER) as request:

            def fail(status: int, reason: str) -> JSONResponse:
                request.set_attribute("http.response.status_code", status)
                request.set_status(Status(StatusCode.ERROR, reason))
                return JSONResponse({"error": reason}, status)

            try:
                page = await receive(document)
                text = await extract_text(page)
            except TimeoutError:
                return fail(504, "Text recognition passed its time limit")
            except (ValueError, zlib.error):
                return fail(400, "The document could not be read")
            label = await classify_document(text)
            await store(document.sha256, label)
            request.set_attribute("http.response.status_code", 200)
            return {"label": label}

    @app.post("/fault")
    async def set_fault(fault: Fault):
        """The switch the load script uses to break and repair text recognition."""
        app.state.fault_on = fault.on
        return {"on": fault.on}

    return app
