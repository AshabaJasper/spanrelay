import test from "node:test";
import assert from "node:assert/strict";
import { buckets, simulate, summarize } from "../src/telemetry.ts";
import { parseOtlp } from "../src/otlp.ts";
import { readFileSync } from "node:fs";
const example = readFileSync("example.json", "utf8");
test("time buckets preserve every request including the last", () => {
  const traces = simulate(0),
    frames = buckets(traces, 60, 20000);
  assert.equal(frames.flatMap((f) => f.items).length, traces.length);
  assert.ok(frames.at(-1)?.items.length);
  assert.ok(frames[24].summary.burn > 1);
});
test("slow archive raises latency without failing requests", () => {
  const slow = buckets(simulate(1))[24].summary;
  assert.equal(slow.failed, 0);
  assert.ok(slow.p95! > buckets(simulate(2))[24].summary.p95!);
});
test("nearest rank counts root duration, not child duration", () => {
  const rows = simulate(0).slice(0, 20);
  rows.forEach((r, i) => (r.spans[0].duration = i + 1));
  assert.equal(summarize(rows).p95, 19);
  assert.equal(summarize([]).p95, null);
});
test("sub-millisecond differences survive epoch offsets and a handled child failure", () => {
  const [trace] = parseOtlp(example);
  assert.equal(trace.spans[1].start, 0.000123);
  assert.equal(trace.spans[1].error, true);
  assert.equal(summarize([trace]).failed, 0);
});
test("rejects missing parent and cycles", () => {
  for (const id of ["2222222222222222", "3333333333333333"]) {
    const data = JSON.parse(example);
    data.resourceSpans[0].scopeSpans[0].spans[1].parentSpanId = id;
    assert.throws(() => parseOtlp(JSON.stringify(data)), /cyclic/);
  }
});
test("rejects duplicate spans and malformed identifiers", () => {
  assert.throws(
    () => parseOtlp(example.replace("2222222222222222", "1111111111111111")),
    /distinct/,
  );
  assert.throws(
    () => parseOtlp(example.replace("2222222222222222", "bad")),
    /hex/,
  );
});

test("short captures truncate trailing blanks while keeping internal gaps", () => {
  const [one] = parseOtlp(example);
  assert.equal(buckets([one]).length, 1);
  const frames = buckets([one, { ...one, at: one.at + 2 }]);
  assert.deepEqual(
    frames.map((f) => f.items.length),
    [1, 0, 1],
  );
  assert.equal(frames[0].width, 1);
  assert.equal(frames[1].summary.p95, null);
});
test("selected incident windows are independent of full-run summaries", () => {
  const peak = buckets(simulate(0), 60, 20000)[24];
  assert.equal(peak.summary.failed, 46);
  assert.equal(peak.summary.count, 91);
  assert.equal(peak.summary.p95, 1213);
  assert.equal(buckets(simulate(1), 60, 20000)[24].summary.p95, 1207);
});
