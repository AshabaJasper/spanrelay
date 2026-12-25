# spanrelay

[![Verify](https://github.com/AshabaJasper/spanrelay/actions/workflows/check.yml/badge.svg)](https://github.com/AshabaJasper/spanrelay/actions/workflows/check.yml)

**Finds the step that made a small service slow, using timings recorded from every request.**

[Open the live demo](https://ashabajasper.github.io/AshabaJasper/spanrelay/) - [second copy on Vercel](https://spanrelay-ashaba.vercel.app) - [How it works](docs/how-it-works.md) - [Design notes](docs/design.md)

[![Two requests drawn as bars on the same scale. The slow one is almost entirely one amber block, the recognise text step](docs/demo.png)](https://ashabajasper.github.io/AshabaJasper/spanrelay/)

## The question

A service receives documents, reads their text, labels them and stores the result. For two minutes, people wait too long and some get an error. **Which step made the service slow?**

## The answer

**The "recognise text" step.** While it was broken, its typical time rose from 139 ms to 811 ms. The step has a limit of 1 second. In 240 of 3,212 requests it passed that limit, and the request failed. The other steps kept their usual speed.

| Part of the run | Requests | Failed | p95 wait | Burn rate |
| --- | ---: | ---: | ---: | ---: |
| Fault off | 2,417 | 0 (0.0%) | 315 ms | 0.0x |
| Fault on | 795 | 240 (30.2%) | 1.1 s | 30.2x |
| Worst 10 seconds (from 3:00) | 74 | 26 (35.1%) | 1.1 s | 35.1x |
| Whole run | 3,212 | 240 (7.5%) | 1.08 s | 7.5x |

| Step | Typical time, fault off | Typical time, fault on |
| --- | ---: | ---: |
| receive document | 23 ms | 24 ms |
| prepare page | 46 ms | 46 ms |
| recognise text | 139 ms | 811 ms |
| classify document | 31 ms | 31 ms |
| store result | 30 ms | 31 ms |

`npm run report` prints these tables from the recording, and a test fails if they differ from this page.

- **p95 wait**: 19 of every 20 requests were at least this fast.
- **Burn rate**: how many times faster than allowed the service used up its permitted failures. The target here is 99% success, so 1 failure in 100 is allowed.
- **Typical time** is the median: half of the requests were faster and half were slower.

## How it works

```mermaid
flowchart LR
  L[Load script] -->|documents| S
  L -->|fault on, fault off| S
  subgraph S[Python service]
    direction LR
    A[receive document] --> B[prepare page] --> C[recognise text] --> D[classify document] --> E[store result]
  end
  S -->|one span per step| X[OTLP JSON exporter]
  X --> R[(Full recording)]
  R -->|npm run pack:run| P[Compact copy]
  P --> W[Web page]
  R -->|40 requests| M[Sample file]
  M -->|importer| W
```

1. A small FastAPI service handles each document in named steps. The [OpenTelemetry](https://opentelemetry.io) Python SDK times every step. One timed step is a **span**. All the spans of one request are a **trace**.
2. A load script sends documents at random moments for eight minutes. After three minutes it switches a fault on, and two minutes later it switches it off.
3. An exporter written for this project saves the spans as OTLP JSON, the standard OpenTelemetry format.
4. The page works out the **self time** of each step: the time it was busy itself, not waiting for the steps it called. It compares the slowest 5% of requests with the faster half. The step whose self time grew the most is the answer. The analysis is never told when the fault was on.

The [walkthrough](docs/how-it-works.md) explains each part with links into the code.

## Run it yourself

The page needs Node.js 24 or newer.

```sh
git clone https://github.com/AshabaJasper/spanrelay.git
cd spanrelay
npm ci
npm test
npm run dev
```

To make your own recording you also need Python 3.13. The recording takes eight minutes and replaces the one in `recordings/`.

```sh
python -m venv .venv
.venv/bin/pip install -r service/requirements.txt   # Windows: .venv\Scripts\pip
.venv/bin/python -m unittest
.venv/bin/python -m service.record
npm run pack:run
npm run report
```

The service listens on `127.0.0.1` only and stops when the recording ends. Your numbers will differ a little, because the timings are real. The page updates itself. Paste the new report into this README.

You can also open your own trace file on the page. It accepts OTLP JSON, as one document or as JSON Lines, up to 20 MB. The file stays in your browser.

## What is real and what is simulated

| Real | Staged |
| --- | --- |
| The service, the HTTP requests and the OpenTelemetry spans | The documents are invented text |
| Every timing on the page, measured on a laptop running Windows 11 | The fault was switched on by a script |
| The 240 failures: a time limit really stopped those requests | Most of each step is a planned wait that stands in for a disk, a network or a text-recognition engine |
| Small jobs in each step: decoding, checking a fingerprint, matching keywords, writing to SQLite | No real text recognition takes place |

No request was left out. The page uses a compact copy that keeps every request and every step, rounds times to 0.1 ms and drops the extra attributes. The full recording is [recordings/run.otlp.jsonl.gz](recordings/run.otlp.jsonl.gz).

## Design decisions

- **Self time, not total time.** The whole request is always the longest span, so ranking by total time would blame the wrong thing.
- **Load that does not wait.** The load script sends each request on schedule even when earlier ones are stuck. If it waited, a slow service would receive fewer requests and look healthier than it was.
- **One importer for everything.** The full recording, the sample and a visitor's file all pass through the same parser. A test reads the whole recording with it.
- **Forgiving import.** Clock differences, missing callers and long traces are normal in real files. The importer accepts what it can draw and says what it skipped.
- **Colour has one meaning.** Amber is the step that took the most time. Red is a failure, always with a word beside it.

More in the [design notes](docs/design.md).

## Limits

- This is a test bench, not a product. The service has no real users.
- The fault has one known cause. Real incidents often have several.
- Everything ran in one process on one laptop, so no trace crosses from one server to another.
- The other steps stayed steady partly because nothing in this service makes them compete for the same resource.
- The method shows where the time went, not why that step became slow.
- The page reads finished recordings. It does not watch a live service or send alerts.

## Licence

Code and recording: [MIT](LICENSE). Made by [Ashaba Joshua Jasper](https://ashabajasper.github.io/AshabaJasper/).
