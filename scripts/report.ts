// Prints every number the README quotes, computed from the recorded run.
// Run with: npm run report
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { formatCount, formatDuration, formatElapsed, formatPercent } from "../src/format.ts";
import { unpackRun, type PackedRun } from "../src/recording.ts";
import {
  medianSelfTimeByStep,
  rankStepsByGrowth,
  splitIntoBuckets,
  summarize,
  worstBucketIndex,
  type Trace,
} from "../src/telemetry.ts";

export function report(run: PackedRun): string {
  const traces = unpackRun(run);
  const [on, off] = run.faultWindow;
  const during = traces.filter(({ startedAt }) => startedAt >= on && startedAt < off);
  const outside = traces.filter((trace) => !during.includes(trace));
  const buckets = splitIntoBuckets(traces, 10_000);
  const worst = buckets[worstBucketIndex(buckets)];
  const worstAt = formatElapsed(worst.startedAt - buckets[0].startedAt, worst.width);

  const row = (label: string, group: Trace[]) => {
    const { count, failed, failureRate, p95, burnRate } = summarize(group);
    return `| ${label} | ${formatCount(count)} | ${formatCount(failed)} (${formatPercent(failureRate)}) | ${formatDuration(p95!)} | ${burnRate.toFixed(1)}x |`;
  };
  const before = medianSelfTimeByStep(outside);
  const after = medianSelfTimeByStep(during);
  return [
    "| Part of the run | Requests | Failed | p95 wait | Burn rate |",
    "| --- | ---: | ---: | ---: | ---: |",
    row("Fault off", outside),
    row("Fault on", during),
    row(`Worst 10 seconds (from ${worstAt})`, worst.traces),
    row("Whole run", traces),
    "",
    "| Step | Typical time, fault off | Typical time, fault on |",
    "| --- | ---: | ---: |",
    ...run.steps
      .filter(({ name }) => !["POST /documents", "extract text"].includes(name))
      .map(({ name }) => `| ${name} | ${formatDuration(before.get(name)!)} | ${formatDuration(after.get(name)!)} |`),
    "",
    "| Step | Own time, faster half of requests | Own time, slowest 5% |",
    "| --- | ---: | ---: |",
    ...rankStepsByGrowth(traces).map(({ name, normal, slow }) => `| ${name} | ${formatDuration(normal)} | ${formatDuration(slow)} |`),
  ].join("\n");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(report(JSON.parse(readFileSync("src/run.json", "utf8"))));
