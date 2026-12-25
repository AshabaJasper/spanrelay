# How spanrelay works

A walkthrough for someone who has never traced a program. It follows one document from the load script to the amber bar on the page. Line numbers match the code in this version.

## 1. The problem

A service takes in a document and does several jobs in a row. One day it becomes slow. A stopwatch on the whole request tells you **that** it is slow. It does not tell you **which job** is slow.

So put a stopwatch on every job.

| Word | Meaning | In this project |
| --- | --- | --- |
| Request | One job sent to a service | One document |
| Span | One timed step: a name, a start, an end, and the step that called it | "recognise text", 141 ms |
| Trace | All the spans of one request | 7 spans for a request that succeeds |
| Root | The span with no caller. It covers the whole request | "POST /documents" |

## 2. The service

[service/app.py](../service/app.py) is a small web service. This is the path of one request:

```text
POST /documents
  receive document      decode the upload, check its fingerprint
  extract text
    prepare page        unpack the page
    recognise text      read the text, with a limit of 1 second
  classify document     choose a label from the words
  store result          save the label in SQLite
```

Each step does a little real work and then waits ([app.py:83](../service/app.py#L83)). The wait stands in for a disk, a network or a text-recognition engine.

**How a step becomes a span.** Look at `with step("receive document"):` ([app.py:87](../service/app.py#L87)). Entering the `with` block starts the clock and leaving it stops the clock. OpenTelemetry remembers which span is open. A span that starts inside another one records it as its parent. That is why the nested `with` blocks in `extract_text` ([app.py:94](../service/app.py#L94)) become a tree.

**The fault.** `recognition_seconds` ([app.py:54](../service/app.py#L54)) decides how long recognition takes. Normally that is 90 to 170 ms. With the fault on, the middle value is about 0.8 seconds, and some requests need much longer. `asyncio.timeout` ([app.py:101](../service/app.py#L101)) stops the step after 1 second. The span is marked as failed, and the caller gets status 504, which means "timed out".

## 3. The load

[service/record.py](../service/record.py) starts the service, sends it documents for eight minutes and stops it.

- Documents leave at random moments, 6.5 per second on average ([record.py:46](../service/record.py#L46)). Arrivals like this are called a **Poisson process**.
- Each request leaves on time, even if earlier ones are stuck ([record.py:66](../service/record.py#L66)). This is an **open-loop** test. A script that waited for each reply would slow down with the service and hide part of the problem. That mistake is called **coordinated omission**.
- The script switches the fault on after 180 seconds and off after 300 ([record.py:73](../service/record.py#L73)). It writes down both moments.

The script also counts the replies it receives. A test checks that this count matches the traces ([tests/recording.test.ts](../tests/recording.test.ts)). Both say 240 failures.

## 4. The file

OpenTelemetry has a standard format called OTLP. [service/otlp_json.py](../service/otlp_json.py) writes spans in its JSON form. One span looks like this, shortened:

```json
{
  "traceId": "32 hex characters, the same for every step of one request",
  "spanId": "16 hex characters",
  "parentSpanId": "the spanId of the caller",
  "name": "recognise text",
  "startTimeUnixNano": "1798184565000000000",
  "endTimeUnixNano": "1798184565141000000",
  "status": { "code": 0 }
}
```

Two details are easy to get wrong ([otlp_json.py:44](../service/otlp_json.py#L44)):

- Times are **strings**. Nanoseconds since 1970 need 19 digits, and a JavaScript number is only exact to about 16.
- Python counts span kinds from 0, and OTLP counts them from 1.

Each batch of spans becomes one line of JSON. This layout is called **JSON Lines**. A file can grow line by line without rewriting what is already there.

The full recording is 6.2 MB. `npm run pack:run` ([scripts/pack.ts](../scripts/pack.ts)) turns it into a compact copy for the page. Every request and every step is kept. Times are rounded to 0.1 ms, and names are stored once ([src/recording.ts:22](../src/recording.ts#L22)).

## 5. Reading a file safely

A visitor can open any file, so [src/otlp.ts](../src/otlp.ts) trusts nothing.

1. Check the file type and size before reading it ([otlp.ts:26](../src/otlp.ts#L26)).
2. Try one JSON document first, then JSON Lines ([otlp.ts:84](../src/otlp.ts#L84)).
3. Check every ID and time ([otlp.ts:133](../src/otlp.ts#L133)). Times stay as `BigInt`, a whole number of any size, until they become a small offset from the start of the request.
4. Build the tree ([otlp.ts:167](../src/otlp.ts#L167)). A trace needs exactly one starting point and no circles.

Real files are untidy. A step can seem to start before its caller because two clocks disagree. The importer keeps such steps and says so. A trace that cannot be drawn is skipped with a reason, and the others still load.

## 6. Finding the slow step

All of this is in [src/telemetry.ts](../src/telemetry.ts).

### Self time

These are the times of the normal request on the page:

| Step | Total time | Self time |
| --- | ---: | ---: |
| extract text | 188 ms | under 1 ms |
| prepare page | 47 ms | 47 ms |
| recognise text | 141 ms | 141 ms |

"extract text" looks like the slowest step, but it only waited for the two steps under it. **Self time** removes that waiting: a step's own duration minus the time covered by its children ([telemetry.ts:148](../src/telemetry.ts#L148)).

If two children run at the same moment, the shared time is subtracted once. Try it on paper. A parent runs from 0 to 100. Its children run from 10 to 60 and from 20 to 80. Together they cover 10 to 80, which is 70. The self time is 30.

### Slow requests against ordinary ones

`rankStepsByGrowth` ([telemetry.ts:213](../src/telemetry.ts#L213)) does four things:

1. Sort the requests by duration.
2. Take the slowest 5% as one group and the faster half as the other.
3. For each step, find the middle self time (the **median**) in both groups.
4. Rank the steps by how much that time grew.

| Step | Faster half | Slowest 5% |
| --- | ---: | ---: |
| recognise text | 124 ms | 1.01 s |
| prepare page | 46 ms | 47 ms |
| receive document | 23 ms | 24 ms |

The function never sees the fault times. The page shades them on the chart so you can check the answer.

Why compare two groups? Because the longest step is not always the broken one. A step that always takes a second is normal. A step that used to take 124 ms and now takes a second is news.

## 7. The three measures

**p95** ([telemetry.ts:69](../src/telemetry.ts#L69)). Sort the waits from short to long and take the one 95% of the way along. For 3,212 requests that is number 3,052. The page shows 1.08 s. An average would mix the slow requests with the many fast ones and hide them.

**Error budget.** The service aims for 99% success, so 1 request in 100 may fail. For 3,212 requests that allows about 32 failures.

**Burn rate** ([telemetry.ts:76](../src/telemetry.ts#L76)). The failure rate divided by the allowed rate. Here 240 / 3,212 is 7.5%, and 7.5% / 1% is 7.5. The run used its budget 7.5 times faster than allowed.

## 8. Drawing it

- [src/race.tsx](../src/race.tsx) draws the two long bars at the top. `flattenToSegments` ([telemetry.ts:247](../src/telemetry.ts#L247)) asks which step was working at each moment.
- [src/timeline.tsx](../src/timeline.tsx) draws the run in slices of 10 seconds. The chart is for pointers. The slider and arrow buttons below it do the same job for keyboards and screen readers.
- [src/waterfall.tsx](../src/waterfall.tsx) draws one row per step. Position is when it ran, length is how long it took, and indent is who called it. A hollow bar is a step that was waiting for the steps under it.

## Exercises

1. Change `recognition_seconds` so the fault adds only 50 ms. Record again. Does the analysis still find it?
2. Move the fault to `store`. What changes on the page, and what does not?
3. Run `prepare page` and `recognise text` at the same time with `asyncio.TaskGroup`. Predict the self time of "extract text" first.
4. Replace the median with the average in `medianSelfTimeByStep`. When do the two give different answers?
