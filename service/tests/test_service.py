import base64
import gzip
import hashlib
import json
import tempfile
import unittest
import zlib
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import Link, SpanKind, Status, StatusCode

from service import app as service_app
from service.otlp_json import OtlpJsonFileExporter, to_any_value, to_otlp_document
from service.record import parse_args, record

RECORDINGS = Path(__file__).parents[2] / "recordings"


def spans_in(documents):
    return [
        span
        for document in documents
        for resource in document["resourceSpans"]
        for scope in resource["scopeSpans"]
        for span in scope["spans"]
    ]


class ExporterTest(unittest.TestCase):
    def setUp(self):
        self.memory = InMemorySpanExporter()
        provider = TracerProvider(resource=Resource({"service.name": "test"}))
        provider.add_span_processor(SimpleSpanProcessor(self.memory))
        self.tracer = provider.get_tracer("scope", "1.2")

    def test_ids_times_kind_and_parent(self):
        with self.tracer.start_as_current_span("request", kind=SpanKind.SERVER) as request:
            with self.tracer.start_as_current_span("step") as step:
                step.set_status(Status(StatusCode.ERROR, "too slow"))
        finished = self.memory.get_finished_spans()
        document = json.loads(json.dumps(to_otlp_document(finished)))
        self.assertEqual(len(document["resourceSpans"]), 1)
        self.assertEqual(
            document["resourceSpans"][0]["scopeSpans"][0]["scope"], {"name": "scope", "version": "1.2"}
        )
        child, root = spans_in([document])
        self.assertRegex(root["traceId"], r"^[0-9a-f]{32}$")
        self.assertRegex(root["spanId"], r"^[0-9a-f]{16}$")
        self.assertEqual(root["traceId"], f"{request.get_span_context().trace_id:032x}")
        self.assertNotIn("parentSpanId", root)
        self.assertEqual(child["parentSpanId"], root["spanId"])
        self.assertEqual((root["kind"], child["kind"]), (2, 1))  # OTLP: 2 is server, 1 is internal.
        self.assertEqual(child["status"], {"code": 2, "message": "too slow"})
        self.assertEqual(root["startTimeUnixNano"], str(finished[1].start_time))
        self.assertIsInstance(root["endTimeUnixNano"], str)

    def test_small_ids_keep_their_leading_zeros(self):
        span = self.tracer.start_span("s")
        context = span.get_span_context()
        small = type(context)(0xAB, 0xC, False)
        with patch.object(span, "_context", small):
            span.end()
            [exported] = spans_in([to_otlp_document([span])])
        self.assertEqual(exported["traceId"], "ab".rjust(32, "0"))
        self.assertEqual(exported["spanId"], "c".rjust(16, "0"))

    def test_attribute_types(self):
        self.assertEqual(to_any_value(True), {"boolValue": True})
        self.assertEqual(to_any_value(2**60), {"intValue": str(2**60)})
        self.assertEqual(to_any_value(0.5), {"doubleValue": 0.5})
        self.assertEqual(to_any_value("a"), {"stringValue": "a"})
        self.assertEqual(to_any_value(b"a"), {"bytesValue": "YQ=="})
        self.assertEqual(to_any_value(("a", 1)), {"arrayValue": {"values": [{"stringValue": "a"}, {"intValue": "1"}]}})
        self.assertEqual(
            to_any_value({"k": 1}), {"kvlistValue": {"values": [{"key": "k", "value": {"intValue": "1"}}]}}
        )

    def test_numbers_json_cannot_hold_are_written_as_strings(self):
        values = [float("nan"), float("inf"), float("-inf")]
        wrapped = [to_any_value(value) for value in values]
        self.assertEqual(wrapped, [{"doubleValue": "NaN"}, {"doubleValue": "Infinity"}, {"doubleValue": "-Infinity"}])
        # allow_nan=False makes json.dumps raise if a bare NaN or Infinity is left anywhere.
        json.dumps(wrapped, allow_nan=False)

    def test_events_and_links(self):
        other = self.tracer.start_span("other")
        span = self.tracer.start_span("s", links=[Link(other.get_span_context())])
        span.add_event("note", {"n": 1}, timestamp=5)
        span.end()
        [exported] = spans_in([to_otlp_document([span])])
        self.assertEqual(exported["events"][0]["timeUnixNano"], "5")
        self.assertEqual(exported["links"][0]["spanId"], f"{other.get_span_context().span_id:016x}")

    def test_file_holds_one_document_per_line_and_a_closed_file_reports_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "spans.jsonl"
            exporter = OtlpJsonFileExporter(path)
            for name in ("a", "b"):
                span = self.tracer.start_span(name)
                span.end()
                self.assertEqual(exporter.export([span]).name, "SUCCESS")
            exporter.shutdown()
            self.assertEqual(exporter.export([span]).name, "FAILURE")
            lines = path.read_text(encoding="utf-8").splitlines()
        self.assertEqual([spans_in([json.loads(line)])[0]["name"] for line in lines], ["a", "b"])


class ServiceTest(unittest.TestCase):
    def setUp(self):
        self.memory = InMemorySpanExporter()
        self.client = TestClient(service_app.create_app(SimpleSpanProcessor(self.memory)))

    def send(self, text="invoice total due", sha256=None):
        page = zlib.compress(text.encode())
        body = {
            "content": base64.b64encode(page).decode(),
            "sha256": sha256 or hashlib.sha256(page).hexdigest(),
        }
        return self.client.post("/documents", json=body)

    def tree(self):
        spans = self.memory.get_finished_spans()
        names = {span.context.span_id: span.name for span in spans}
        ordered = sorted(spans, key=lambda span: span.start_time)
        return [(span.name, names[span.parent.span_id] if span.parent else None) for span in ordered]

    def test_every_step_is_a_span_under_its_caller(self):
        response = self.send()
        self.assertEqual((response.status_code, response.json()), (200, {"label": "invoice"}))
        self.assertEqual(
            self.tree(),
            [
                ("POST /documents", None),
                ("receive document", "POST /documents"),
                ("extract text", "POST /documents"),
                ("prepare page", "extract text"),
                ("recognise text", "extract text"),
                ("classify document", "POST /documents"),
                ("store result", "POST /documents"),
            ],
        )

    def test_a_timeout_fails_the_request_and_stops_the_later_steps(self):
        with patch.object(service_app, "RECOGNITION_LIMIT_SECONDS", 0.02):
            response = self.send()
        self.assertEqual(response.status_code, 504)
        failed = {s.name for s in self.memory.get_finished_spans() if s.status.status_code == StatusCode.ERROR}
        self.assertEqual(failed, {"POST /documents", "extract text", "recognise text"})
        self.assertNotIn("store result", [name for name, _ in self.tree()])
        self.assertFalse(any(span.events for span in self.memory.get_finished_spans()))

    def test_the_switch_makes_recognition_slow_and_can_be_turned_off(self):
        seen = []
        with patch.object(service_app, "recognition_seconds", lambda _, on: seen.append(on) or 0):
            for on in (True, False):
                self.assertEqual(self.client.post("/fault", json={"on": on}).json(), {"on": on})
                self.send()
        self.assertEqual(seen, [True, False])

    def test_a_damaged_document_is_refused(self):
        self.assertEqual(self.send(sha256="0" * 64).status_code, 400)
        content = base64.b64encode(b"not compressed").decode()
        body = {"content": content, "sha256": hashlib.sha256(b"not compressed").hexdigest()}
        self.assertEqual(self.client.post("/documents", json=body).status_code, 400)


class RecordingTest(unittest.TestCase):
    def test_a_short_recording_loses_no_request(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder)
            options = "--seconds 2 --rate 10 --fault-from 0.5 --fault-to 1.5 --port 4176 --output"
            meta = record(parse_args([*options.split(), folder]))
            text = gzip.decompress((output / "run.otlp.jsonl.gz").read_bytes()).decode()
        roots = [s for s in spans_in(map(json.loads, text.splitlines())) if "parentSpanId" not in s]
        self.assertEqual(len(roots), sum(meta["responses"].values()))

    def test_the_committed_recording_matches_what_the_client_saw(self):
        meta = json.loads((RECORDINGS / "run.meta.json").read_text(encoding="utf-8"))
        text = gzip.decompress((RECORDINGS / "run.otlp.jsonl.gz").read_bytes()).decode()
        roots = [s for s in spans_in(map(json.loads, text.splitlines())) if "parentSpanId" not in s]
        failed = [s for s in roots if s["status"]["code"] == 2]
        self.assertEqual(len(roots), sum(meta["responses"].values()))
        self.assertEqual(len(failed), meta["responses"]["504"])
        # Every failure falls in the fault window, give or take one request in flight.
        for span in failed:
            started = int(span["startTimeUnixNano"]) // 1_000_000
            self.assertGreaterEqual(started, meta["faultOnUnixMs"] - 1000)
            self.assertLessEqual(started, meta["faultOffUnixMs"])


if __name__ == "__main__":
    unittest.main()
