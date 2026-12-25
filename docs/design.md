# Design notes

Why the project is built this way. For a guided tour, read [how it works](how-it-works.md).

## Recorded, not generated

An earlier version made its data with a random number generator. It drew the same shapes, but it only showed that the page agreed with its own generator. The data now comes from a running service, with timings that nobody typed in. The fault is still deliberate. That is useful, because the right answer is known and the analysis can be checked against it.

## Why these choices

| Choice | Reason | Cost |
| --- | --- | --- |
| Compare self time between slow and ordinary requests | Finds what changed, not what is always long | Needs enough ordinary requests to compare with |
| Medians, not averages | A few extreme values cannot move them | Hides the spread inside each group |
| Slowest 5% as the slow group | Matches p95 and needs no setting | A fault that touches very few requests is diluted |
| Open-loop load | The slowdown cannot reduce its own traffic | Needs more open connections |
| Whole recording kept, no sampling | Every number can be recomputed | 720 KB in the repository |
| Compact copy for the page | The page carries 330 KB, not 6 MB | One more step, checked by a test and by CI |
| Service and load script in one process | One command, and a clean stop that saves every span | The two share a processor, so very short times include some noise |

## Import contract

The importer reads [OTLP JSON](https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding) as one document or as JSON Lines. The [sample](../recordings/sample.otlp.jsonl) is a working example.

| Limit | Value |
| --- | --- |
| File types | `.json`, `.jsonl`, `.ndjson` |
| File size | 20 MB |
| Spans in a file | 50,000 |
| Spans in one trace | 2,000 |

| Situation | What happens |
| --- | --- |
| A step runs outside its caller's time | Drawn as recorded, with a note |
| The first step was called by something outside the file | Treated as the request, with a note |
| Several starting points, a circle, or a repeated span ID | That trace is skipped, with the reason |
| A span has a bad ID, time or name | That trace is skipped, with the reason |
| Metrics or logs in the same file | Skipped, with a note |
| No trace can be drawn | The file is refused and the current data stays |

A request counts as failed when its root span has status code 2. A failed step inside a request that recovered does not count. Attributes, events and links are ignored.

## Calculations

- **p95** is the value at rank `ceil(0.95 x n)` after sorting (the nearest-rank method). It is always a wait that really happened.
- **Burn rate** is `failure rate / (1 - 0.99)`. It covers this run only. It does not predict a monthly budget.
- **Slices** are 10 seconds for the recorded run. An imported file is cut into equal slices of about five requests each, and never more than 60. A request belongs to the slice it started in.
- **A normal request** is the middle one when the successful requests are sorted by duration.

## Visual rules

- Amber means one thing in the charts: the step that took the most time itself. The chart also uses a faint amber shade for the period when the fault was on.
- Red means failed, and a word or icon always comes with it.
- A hollow bar is a step that was waiting for the steps under it.
- Two requests that are compared always share one scale.
- The top bars can be played at real speed, so a second feels like a second.
