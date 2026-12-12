# SpanRelay

[![Verify](https://github.com/AshabaJasper/spanrelay/actions/workflows/check.yml/badge.svg)](https://github.com/AshabaJasper/spanrelay/actions/workflows/check.yml) &nbsp; **[Open live demo](https://ashabajasper.github.io/AshabaJasper/spanrelay/)** · [Vercel](https://spanrelay-ashaba.vercel.app) · [Design notes](docs/design.md) · [MIT license](LICENSE) · [Ashaba Joshua Jasper](https://ashabajasper.dev)

**What broke when the intake queue slowed down?** SpanRelay replays a document pipeline request by request. Compare a timeout with a slow archive, then open the trace behind a spike.

**Try it** &nbsp; At 10:08 UTC, the **OCR timeout** scenario has 46 failed requests out of 91. Switch to **Slow archive**. The selected window’s p95 changes from 1,213 ms to 1,207 ms while errors fall to zero. Inspect the final span to see where that time went.

[![Request histogram above a waterfall of parallel OCR and metadata service calls](docs/demo.png)](https://ashabajasper.github.io/AshabaJasper/spanrelay/)

## Three repeatable incidents

The simulator uses a fixed seed and a 20-minute window. Summary metrics cover the entire run. The waterfall follows the selected 20-second bucket and starts on its slowest request.

| Scenario | Requests | Failed | p95 | Error budget burn |
| --- | ---: | ---: | ---: | ---: |
| OCR timeout | 2,642 | 311 | 1,198 ms | 11.77× |
| Slow archive | 2,657 | 0 | 1,137 ms | 0× |
| Healthy traffic | 2,155 | 0 | 401 ms | 0× |

The availability target is 99%. A slow success uses no availability budget. Track a separate latency objective if a late response is also a service failure.

## Read the incident

At 10:08 UTC, the timeout simulation has a 50.5% failure rate in one 20-second window. The full run has an 11.8% failure rate. Using the full average alone would hide the severity of the spike. Follow the slowest request and compare where the waterfall ends. A timeout stops before the archive write, while a slow successful request spends most of its time inside that write.

## Inspect a trace file

Use **OTLP** to open [example.json](example.json). Its root succeeds despite a failed cache lookup. The importer accepts a documented subset of [OTLP JSON](https://opentelemetry.io/docs/specs/otlp/#json-protobuf-encoding). Files stay in browser memory. Use anonymized exports.

- [Telemetry engine](src/telemetry.ts) builds repeatable workloads, groups requests and calculates nearest-rank p95.
- [Import adapter](src/otlp.ts) checks trace structure and subtracts epoch timestamps as big integers before converting durations to milliseconds.
- [Regression tests](tests/trace.test.ts) cover malformed trees, sub-millisecond differences, error accounting and bucket boundaries.

The demo is an offline investigation tool. It has no live collector or paging integration.

## Run locally

Use Node.js 24 and npm. The demo runs in the browser without an API key.

```sh
git clone https://github.com/AshabaJasper/spanrelay.git
cd spanrelay
npm ci
npm test
npm run build
npm run dev
```

Open the local URL printed by Vite. For changes, include a small regression test and run the checks above. [Design notes](docs/design.md) explain the data contract and tradeoffs.

## Data and license

The bundled traces are simulated. The workload uses fictional services and contains no document contents, patient information or client telemetry.

Code is available under the [MIT license](LICENSE).
