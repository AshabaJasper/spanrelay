import test from "node:test";
import assert from "node:assert/strict";
import { checkFile, MAX_FILE_BYTES, parseOtlp } from "../src/otlp.ts";

const TRACE = "ab".repeat(16);
const NOON = 1_768_039_200_000_000_000n;
const spanId = (n: number) => n.toString(16).padStart(16, "0");

type Options = { parent?: number; start?: number; end?: number; traceId?: string } & Record<string, unknown>;
const span = (id: number, { parent, start = 0, end = 1_000_000, traceId = TRACE, ...rest }: Options = {}) => ({
  traceId,
  spanId: spanId(id),
  ...(parent === undefined ? {} : { parentSpanId: spanId(parent) }),
  name: "step " + id,
  startTimeUnixNano: String(NOON + BigInt(start)),
  endTimeUnixNano: String(NOON + BigInt(end)),
  ...rest,
});
const exportOf = (...spans: object[]) => ({ resourceSpans: [{ scopeSpans: [{ spans }] }] });
const parse = (...spans: object[]) => parseOtlp(JSON.stringify(exportOf(...spans)));

test("sub-millisecond differences survive large epoch timestamps", () => {
  const { traces } = parse(span(1), span(2, { parent: 1, start: 123, end: 500 }));
  assert.equal(traces[0].spans[1].start, 0.000123);
  assert.equal(traces[0].startedAt, Number(NOON / 1_000_000n));
});

test("a failed step inside a successful request does not fail the request", () => {
  const { traces } = parse(span(1), span(2, { parent: 1, status: { code: 2 } }));
  assert.deepEqual(traces[0].spans.map((s) => s.failed), [false, true]);
  assert.equal(parse(span(1, { status: { code: "STATUS_CODE_ERROR" } })).traces[0].spans[0].failed, true);
});

test("JSON Lines are accepted, and one trace may be spread over several lines", () => {
  const lines = [exportOf(span(2, { parent: 1 })), exportOf(span(1)), exportOf(span(3, { traceId: "cd".repeat(16), start: 5e6, end: 6e6 }))];
  const text = lines.map((line) => JSON.stringify(line)).join("\r\n") + "\n\n";
  const { traces, notes } = parseOtlp(text);
  assert.deepEqual(traces.map((t) => t.spans.length), [2, 1]);
  assert.deepEqual(notes, []);
});

test("clock skew is accepted with a note, and the recorded times are kept", () => {
  const { traces, notes } = parse(span(1, { end: 4e6 }), span(2, { parent: 1, start: -2e6, end: 5e6 }));
  assert.equal(traces[0].spans[1].start, -2);
  assert.match(notes.join(), /1 step ran outside/);
});

test("a trace may hold far more than 128 spans, up to a stated limit", () => {
  const many = (count: number) => [span(1), ...Array.from({ length: count - 1 }, (_, i) => span(i + 2, { parent: 1 }))];
  assert.equal(parse(...many(1500)).traces[0].spans.length, 1500);
  assert.throws(() => parse(...many(2001)), /more than 2,000 spans/);
});

test("a step that took no measurable time is accepted", () => {
  assert.equal(parse(span(1, { start: 0, end: 0 })).traces[0].spans[0].duration, 0);
});

test("a first step whose caller is in another file becomes the request", () => {
  const { traces, notes } = parse(span(5, { parent: 99 }), span(6, { parent: 5 }));
  assert.deepEqual(traces[0].spans.map((s) => s.depth), [0, 1]);
  assert.match(notes.join(), /not in this file/);
});

test("broken traces are skipped with a reason while good ones load", () => {
  const bad = "cd".repeat(16);
  const { traces, notes } = parse(span(1), span(1, { traceId: bad }), span(2, { traceId: bad, parent: 42 }));
  assert.equal(traces.length, 1);
  assert.match(notes[0], /Skipped 1 of 2 traces.*separate starting points/);
});

test("a bad span spoils only its own trace", () => {
  const bad = "cd".repeat(16);
  const cases: object[] = [
    span(1, { traceId: bad, endTimeUnixNano: "0" }),
    span(1, { traceId: bad, name: "" }),
    span(1, { traceId: "short" }),
  ];
  for (const badSpan of cases) {
    const { traces, notes } = parse(span(1), badSpan);
    assert.equal(traces.length, 1);
    assert.match(notes[0], /Skipped 1 of 2 traces/);
  }
});

test("lines with metrics, logs or nothing are skipped with a note", () => {
  const good = JSON.stringify(exportOf(span(1)));
  for (const other of ['{"resourceMetrics":[]}', "{}"]) {
    const { traces, notes } = parseOtlp(good + "\n" + other);
    assert.equal(traces.length, 1);
    assert.match(notes[0], /Skipped 1 part of the file/);
  }
});

test("circles and repeated span IDs are rejected", () => {
  assert.throws(() => parse(span(1, { parent: 2 }), span(2, { parent: 1 })), /circle/);
  assert.throws(() => parse(span(1), span(2, { parent: 3 }), span(3, { parent: 2 })), /circle/);
  assert.throws(() => parse(span(1), span(1)), /same span ID twice/);
});

test("error messages say what is wrong with the file", () => {
  assert.throws(() => parseOtlp("  "), /empty/);
  assert.throws(() => parseOtlp("hello"), /not valid JSON or JSON Lines/);
  assert.throws(() => parseOtlp(JSON.stringify(exportOf(span(1))) + '\n{"resourceSp'), /Line 2 .*cut short/);
  assert.throws(() => parseOtlp("[1, 2]"), /"resourceSpans" is missing/);
  assert.throws(() => parseOtlp('{"resourceSpans": 4}'), /should be a list/);
  assert.throws(() => parseOtlp('{"resourceSpans": []}'), /contains no spans/);
  assert.throws(() => parse(span(1, { spanId: "bad" })), /bad spanId/);
  assert.throws(() => parse(span(1, { startTimeUnixNano: 1768039200000000000 })), /string of digits/);
  assert.throws(() => parse(span(1, { start: 9, end: 3 })), /ends before it starts/);
  assert.throws(() => parse(span(1, { name: " " })), /no name/);
});

test("file type and size are checked before the file is read", () => {
  assert.equal(checkFile("run.JSONL", 10), null);
  assert.equal(checkFile("run.json", MAX_FILE_BYTES), null);
  assert.match(checkFile("photo.png", 10)!, /not a trace file/);
  assert.match(checkFile("run.json", 0)!, /empty/);
  assert.match(checkFile("run.json", MAX_FILE_BYTES + 1)!, /limit is 20 MB/);
});
