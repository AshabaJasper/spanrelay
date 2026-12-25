"""Write OpenTelemetry spans to a file as OTLP JSON.

OTLP is the format OpenTelemetry uses to pass traces around. This exporter writes
JSON Lines: each batch of spans becomes one complete OTLP JSON document on one line.

Specification: https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding
"""

import base64
import json
import math
from collections.abc import Mapping, Sequence
from pathlib import Path

from opentelemetry.sdk.trace import ReadableSpan
from opentelemetry.sdk.trace.export import SpanExporter, SpanExportResult


def to_any_value(value) -> dict:
    """Wrap a Python value the way OTLP does, with its type as the key."""
    if isinstance(value, bool):  # Before int: in Python, True is also an int.
        return {"boolValue": value}
    if isinstance(value, int):
        return {"intValue": str(value)}  # 64-bit numbers travel as strings in OTLP JSON.
    if isinstance(value, float):
        if not math.isfinite(value):
            # JSON has no NaN or Infinity, so OTLP JSON writes them as these three strings.
            name = "NaN" if math.isnan(value) else "Infinity" if value > 0 else "-Infinity"
            return {"doubleValue": name}
        return {"doubleValue": value}
    if isinstance(value, bytes):
        return {"bytesValue": base64.b64encode(value).decode()}
    if isinstance(value, Mapping):
        return {"kvlistValue": {"values": to_attributes(value)}}
    if isinstance(value, Sequence) and not isinstance(value, str):
        return {"arrayValue": {"values": [to_any_value(item) for item in value]}}
    return {"stringValue": str(value)}


def to_attributes(attributes: Mapping | None) -> list[dict]:
    return [{"key": key, "value": to_any_value(value)} for key, value in (attributes or {}).items()]


def to_otlp_span(span: ReadableSpan) -> dict:
    context = span.get_span_context()
    result = {
        "traceId": f"{context.trace_id:032x}",
        "spanId": f"{context.span_id:016x}",
        "name": span.name,
        # The SDK counts span kinds from 0 and OTLP counts them from 1.
        "kind": span.kind.value + 1,
        "startTimeUnixNano": str(span.start_time),
        "endTimeUnixNano": str(span.end_time),
        "attributes": to_attributes(span.attributes),
        "status": {"code": span.status.status_code.value},
    }
    if span.parent is not None:
        result["parentSpanId"] = f"{span.parent.span_id:016x}"
    if span.status.description:
        result["status"]["message"] = span.status.description
    if span.events:
        result["events"] = [
            {
                "timeUnixNano": str(event.timestamp),
                "name": event.name,
                "attributes": to_attributes(event.attributes),
            }
            for event in span.events
        ]
    if span.links:
        result["links"] = [
            {
                "traceId": f"{link.context.trace_id:032x}",
                "spanId": f"{link.context.span_id:016x}",
                "attributes": to_attributes(link.attributes),
            }
            for link in span.links
        ]
    return result


def to_otlp_document(spans: Sequence[ReadableSpan]) -> dict:
    """Group spans by the service (resource) and the library (scope) that made them."""
    groups: dict[tuple, dict] = {}
    for span in spans:
        scope = span.instrumentation_scope
        key = (span.resource, scope)
        if key not in groups:
            groups[key] = {
                "resource": {"attributes": to_attributes(span.resource.attributes)},
                "scopeSpans": [
                    {
                        "scope": {"name": scope.name, "version": scope.version or ""} if scope else {},
                        "spans": [],
                    }
                ],
            }
        groups[key]["scopeSpans"][0]["spans"].append(to_otlp_span(span))
    return {"resourceSpans": list(groups.values())}


class OtlpJsonFileExporter(SpanExporter):
    """Append every batch of finished spans to a file, one JSON document per line."""

    def __init__(self, path: Path):
        self._file = open(path, "w", encoding="utf-8", newline="\n")

    def export(self, spans: Sequence[ReadableSpan]) -> SpanExportResult:
        try:
            self._file.write(json.dumps(to_otlp_document(spans), separators=(",", ":")) + "\n")
            self._file.flush()
        except (OSError, ValueError):  # Disk full, or the file is already closed.
            return SpanExportResult.FAILURE
        return SpanExportResult.SUCCESS

    def shutdown(self) -> None:
        self._file.close()
