import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { parseOtlp } from "../src/otlp.ts";
import { packRun, unpackRun, type PackedRun } from "../src/recording.ts";
import { rankStepsByGrowth, summarize } from "../src/telemetry.ts";
import { report } from "../scripts/report.ts";

const run: PackedRun = JSON.parse(readFileSync("src/run.json", "utf8"));
const meta = JSON.parse(readFileSync("recordings/run.meta.json", "utf8"));
const recordingText = gunzipSync(readFileSync("recordings/run.otlp.jsonl.gz")).toString();
const traces = unpackRun(run);

test("the importer reads the full OpenTelemetry recording without a single note", () => {
  const { traces: full, notes } = parseOtlp(recordingText);
  assert.deepEqual(notes, []);
  assert.deepEqual(packRun(full, [meta.faultOnUnixMs, meta.faultOffUnixMs]), run);
});

test("packing changes no time by more than 0.05 ms", () => {
  const { traces: full } = parseOtlp(recordingText);
  full.forEach((trace, i) =>
    trace.spans.forEach((span, j) => {
      const packed = traces[i].spans[j];
      assert.equal(packed.name, span.name);
      assert.equal(packed.depth, span.depth);
      assert.equal(packed.failed, span.failed);
      assert.ok(Math.abs(packed.start - span.start) <= 0.0501);
      assert.ok(Math.abs(packed.duration - span.duration) <= 0.0501);
    }),
  );
});

test("the traces agree with the responses the load script received", () => {
  const { count, failed } = summarize(traces);
  assert.equal(failed, meta.responses["504"]);
  assert.equal(count - failed, meta.responses["200"]);
});

test("the analysis names the step that was broken, without being told", () => {
  assert.equal(rankStepsByGrowth(traces)[0].name, "recognise text");
});

test("every failed request failed because text recognition passed its limit", () => {
  for (const { spans } of traces) {
    const step = spans.find(({ name }) => name === "recognise text")!;
    assert.equal(spans[0].failed, step.failed);
    if (step.failed) assert.ok(step.duration >= 1000 * meta.recognitionLimitSeconds);
  }
});

test("the sample is a slice of the recording that holds good and failed requests", () => {
  const { traces: sample, notes } = parseOtlp(readFileSync("recordings/sample.otlp.jsonl", "utf8"));
  assert.deepEqual(notes, []);
  assert.equal(sample.length, 40);
  const known = new Set(run.ids);
  assert.ok(sample.every((trace) => known.has(trace.id.slice(0, 8))));
  const { failed } = summarize(sample);
  assert.ok(failed > 0 && failed < 40);
});

test("the recording holds no file paths from the machine it was made on", () => {
  assert.doesNotMatch(recordingText, /[A-Z]:\\\\|\/home\/|\/Users\//i);
});

test("the README quotes the numbers that the report computes", () => {
  const readme = readFileSync("README.md", "utf8");
  for (const table of report(run).split("\n\n").slice(0, 2)) assert.ok(readme.includes(table), "Run npm run report and paste:\n" + table);
});
