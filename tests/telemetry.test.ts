import test from "node:test";
import assert from "node:assert/strict";
import {
  busiestSpanIndex,
  compareBusiestStep,
  flattenToSegments,
  mostTellingTrace,
  orderAsTree,
  percentile,
  rankStepsByGrowth,
  selfTimes,
  splitIntoBuckets,
  stoppedAtStep,
  summarize,
  typicalTrace,
  worstBucketIndex,
  type Trace,
} from "../src/telemetry.ts";
import { axisMarks, countMarks, formatDuration, formatElapsed } from "../src/format.ts";

type Step = [id: string, parentId: string | null, start: number, duration: number];

const makeTrace = (steps: Step[], { startedAt = 0, failed = false } = {}): Trace => ({
  id: "t" + startedAt,
  startedAt,
  spans: orderAsTree(
    steps.map(([id, parentId, start, duration]) => ({
      id, parentId, name: id, start, duration, failed: failed && parentId === null,
    })),
  ),
});
const oneStep = (duration: number, startedAt = 0, failed = false) =>
  makeTrace([["root", null, 0, duration]], { startedAt, failed });

test("p95 is the nearest rank of the request durations", () => {
  const twenty = Array.from({ length: 20 }, (_, i) => oneStep(i + 1));
  assert.equal(summarize(twenty).p95, 19);
  assert.equal(summarize(twenty.slice(0, 1)).p95, 1);
  assert.equal(summarize([]).p95, null);
  assert.equal(percentile([3, 1, 2], 0.5), 2);
  // 0.07 * 100 is 7.000000000000001 in floating point; the rank must still be 7.
  assert.equal(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 0.07), 7);
});

test("burn rate is the failure rate divided by the allowed failure rate", () => {
  const run = [...Array(9)].map(() => oneStep(1)).concat(oneStep(1, 0, true));
  assert.equal(summarize(run).failureRate, 0.1);
  assert.ok(Math.abs(summarize(run).burnRate - 10) < 1e-9);
  assert.throws(() => summarize(run, 1), /between 0 and 1/);
});

test("steps are listed under the step that called them", () => {
  const trace = makeTrace([
    ["store", "root", 60, 40],
    ["recognise", "extract", 20, 40],
    ["root", null, 0, 100],
    ["extract", "root", 10, 50],
  ]);
  assert.deepEqual(trace.spans.map(({ name, depth }) => [name, depth]), [
    ["root", 0], ["extract", 1], ["recognise", 2], ["store", 1],
  ]);
});

test("self time does not subtract parallel children twice", () => {
  const trace = makeTrace([
    ["root", null, 0, 100],
    ["a", "root", 10, 50],
    ["b", "root", 20, 60],
  ]);
  // The children cover 10 to 80, so the root was busy itself for 30.
  assert.deepEqual(selfTimes(trace), [30, 50, 60]);
  assert.equal(busiestSpanIndex(trace), 2);
});

test("self time ignores the part of a child that runs outside its caller", () => {
  const trace = makeTrace([["root", null, 0, 100], ["late", "root", 90, 50]]);
  assert.deepEqual(selfTimes(trace), [90, 50]);
});

test("segments cover the whole request and show the deepest running step", () => {
  const trace = makeTrace([
    ["root", null, 0, 100],
    ["extract", "root", 10, 60],
    ["recognise", "extract", 30, 40],
  ]);
  const segments = flattenToSegments(trace);
  assert.deepEqual(segments.map((s) => [trace.spans[s.spanIndex].name, s.duration]), [
    ["root", 10], ["extract", 20], ["recognise", 40], ["root", 30],
  ]);
});

test("the step whose own time grew the most is ranked first", () => {
  const request = (slowMs: number, i: number) =>
    makeTrace([
      ["root", null, 0, 60 + slowMs],
      ["always long", "root", 0, 50],
      ["sometimes slow", "root", 50, slowMs],
    ], { startedAt: i });
  const run = [...Array(100)].map((_, i) => request(i < 6 ? 500 : 5, i));
  assert.deepEqual(rankStepsByGrowth(run)[0], { name: "sometimes slow", normal: 5, slow: 500 });
});

test("time slices keep every request, including the last, and the gaps between them", () => {
  const slices = splitIntoBuckets([oneStep(1, 0), oneStep(1, 25), oneStep(1, 20)], 10);
  assert.deepEqual(slices.map((slice) => slice.traces.length), [1, 0, 2]);
  assert.equal(slices[1].summary.p95, null);
  assert.equal(splitIntoBuckets([oneStep(1)]).length, 1);
  const wide = Array.from({ length: 1000 }, (_, i) => oneStep(1, i * 37));
  const automatic = splitIntoBuckets(wide);
  assert.ok(automatic.length <= 60);
  assert.equal(automatic.reduce((sum, slice) => sum + slice.traces.length, 0), 1000);
  // A short file gets fewer slices, about five requests each, so none of them is left empty.
  const short = splitIntoBuckets(Array.from({ length: 40 }, (_, i) => oneStep(1, i * 141)));
  assert.ok(short.length <= 8);
  assert.ok(short.every((slice) => slice.traces.length > 0));
  assert.equal(short.reduce((sum, slice) => sum + slice.traces.length, 0), 40);
});

test("the worst slice has the most failures, or the highest p95 if nothing failed", () => {
  const failing = splitIntoBuckets([oneStep(900, 0), oneStep(5, 10, true)], 10);
  assert.equal(worstBucketIndex(failing), 1);
  assert.equal(worstBucketIndex(splitIntoBuckets([oneStep(5, 0), oneStep(900, 10)], 10)), 1);
});

test("the request to open first is the slowest failed one, or the slowest if none failed", () => {
  const run = [oneStep(900), oneStep(5, 1, true), oneStep(9, 2, true)];
  assert.equal(mostTellingTrace(run).startedAt, 2);
  assert.equal(mostTellingTrace([oneStep(1), oneStep(7)]).spans[0].duration, 7);
});

test("the normal request is the middle successful one", () => {
  const run = [oneStep(1), oneStep(5), oneStep(9), oneStep(999, 0, true)];
  assert.equal(typicalTrace(run).spans[0].duration, 5);
  assert.equal(typicalTrace([oneStep(7, 0, true)]).spans[0].duration, 7);
});

test("durations and axis marks use readable units", () => {
  assert.deepEqual([0, 0.42, 131.6, 999.7, 1049, 20_000, 125_000].map(formatDuration), [
    "0 ms", "0.42 ms", "132 ms", "1 s", "1.05 s", "20 s", "2 min 5 s",
  ]);
  assert.equal(formatElapsed(190_000, 10_000), "3:10");
  assert.equal(formatElapsed(1_250, 50), "0:01.250");
  assert.deepEqual(axisMarks(1080), [0, 500, 1000]);
  assert.deepEqual(axisMarks(0), [0]);
  assert.deepEqual(countMarks(1, 2), [0, 1]);
});

test("comparing a step adds up every step with the same name", () => {
  const rename = (trace: Trace, name: string) => ({
    ...trace,
    spans: trace.spans.map((span) => (span.parentId ? { ...span, name } : span)),
  });
  const slow = rename(makeTrace([["root", null, 0, 600], ["a", "root", 0, 1], ["b", "root", 1, 500]]), "SELECT");
  const normal = rename(makeTrace([["root", null, 0, 60], ["a", "root", 0, 20], ["b", "root", 20, 30]]), "SELECT");
  assert.deepEqual(compareBusiestStep(slow, normal), { name: "SELECT", time: 501, other: 50 });
  assert.equal(compareBusiestStep(slow, oneStep(5)).other, null);
});

test("a request stopped at a step only if that step failed and nothing followed", () => {
  const trace = makeTrace([["root", null, 0, 100], ["load", "root", 0, 80], ["notify", "root", 90, 5]], { failed: true });
  assert.equal(stoppedAtStep(trace, 1), false);
  trace.spans[1].failed = true;
  assert.equal(stoppedAtStep(trace, 1), false);
  trace.spans.pop();
  assert.equal(stoppedAtStep(trace, 1), true);
});
