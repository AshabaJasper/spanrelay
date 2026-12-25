// Turns the full recording into the two files the page uses:
//   src/run.json                    every request, with times rounded to 0.1 ms
//   recordings/sample.otlp.jsonl    a few requests as plain OTLP JSON Lines, for the importer
// Run with: npm run pack:run
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { parseOtlp } from "../src/otlp.ts";
import { packRun } from "../src/recording.ts";

const SAMPLE_REQUESTS = 40;

const meta = JSON.parse(readFileSync("recordings/run.meta.json", "utf8"));
const text = gunzipSync(readFileSync("recordings/run.otlp.jsonl.gz")).toString();
const { traces, notes } = parseOtlp(text);
if (notes.length) throw Error("The recording is not clean: " + notes.join(" "));

writeFileSync("src/run.json", JSON.stringify(packRun(traces, [meta.faultOnUnixMs, meta.faultOffUnixMs])) + "\n");

// Half of the sample comes from just before the fault and half from just after it began.
const firstFaulty = traces.findIndex((trace) => trace.startedAt >= meta.faultOnUnixMs);
const chosen = new Set(
  traces.slice(firstFaulty - SAMPLE_REQUESTS / 2, firstFaulty + SAMPLE_REQUESTS / 2).map((trace) => trace.id),
);
const sampleLines = text.trim().split("\n").flatMap((line) => {
  const document = JSON.parse(line);
  for (const resource of document.resourceSpans)
    for (const scope of resource.scopeSpans)
      scope.spans = scope.spans.filter((span: { traceId: string }) => chosen.has(span.traceId));
  const hasSpans = document.resourceSpans.some((resource: { scopeSpans: { spans: unknown[] }[] }) =>
    resource.scopeSpans.some((scope) => scope.spans.length),
  );
  return hasSpans ? [JSON.stringify(document)] : [];
});
writeFileSync("recordings/sample.otlp.jsonl", sampleLines.join("\n") + "\n");
console.log(`Packed ${traces.length} requests. The sample has ${chosen.size}.`);
