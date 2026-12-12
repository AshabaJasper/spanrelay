# Replay design

```mermaid
flowchart LR
  A[Verify request] --> B[Decode PDF]
  B --> C[Extract text]
  B --> D[Read metadata]
  C --> E[Join results]
  D --> E
  E --> F[Archive]
```

## Interpreting the trace

Extraction and metadata lookup run in parallel. The join waits for the slower branch. Adding the child durations would double-count work. Read elapsed time from the root. A simulated OCR timeout terminates the request before the archive write. In the second scenario only the write slows down.

Replaying a trace changes the selected window, leaving whole-run metrics fixed. Bars count requests by root start time. The trace menu sorts the current bucket by root duration. The viewer aligns spans by offset from the root, so adjacent rows may overlap.

## Import contract

Use an [OTLP JSON export](https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding) with `resourceSpans[].scopeSpans[].spans[]`. The [sample](../example.json) is a complete input. Keep the file within 5 MB and 10,000 spans.

| Field | Contract |
| --- | --- |
| traceId | Nonzero 32-digit hexadecimal ID |
| spanId, parentSpanId | Nonzero 16-digit hex IDs. Omit the parent for the root |
| name | Operation name up to 160 characters |
| startTimeUnixNano, endTimeUnixNano | Unsigned nanosecond decimal strings with positive duration |
| status.code | Integer 0, 1 or 2. Only 2 counts as an error |

Each trace needs one root and at most 128 distinct spans. Spans may arrive out of order or from different resources. All parents must be present and contain their children in time. Partial sampling, clock skew, asynchronous children that outlive parents and linked traces need different handling. Attributes and logs are ignored.

## Calculations

For imported traces the viewer divides the range of start times into at most 60 equal buckets with a minimum width of 1 ms. Empty intervals between requests are retained. Trailing empty frames are dropped, and subsecond windows show millisecond timestamps. Simulations use fixed 20-second buckets. Roots define request outcomes. A failed child can be retried successfully inside a successful root.

The p95 is the observation at one-based rank `ceil(0.95 × n)`. The error rate is failed roots divided by all roots. Burn divides that rate by `1 − 0.99`. For the timeout scenario, `311 / 2642 / 0.01 ≈ 11.77`. This is a burn rate over the selected dataset, not a forecast of an organisation's remaining monthly budget.
