// The recorded run in a compact form, so the page does not have to download 6 MB of JSON.
// `scripts/pack.ts` writes it from the full recording and a test checks that they agree.
import { orderAsTree, type Trace } from "./telemetry.ts";

/** Times are stored as whole tenths of a millisecond. */
const TICKS_PER_MS = 10;
const NUMBERS_PER_STEP = 4;

export interface PackedRun {
  /** Start of the first request, in milliseconds since 1970. */
  startedAt: number;
  /** When the fault was switched on and off, in milliseconds since 1970. */
  faultWindow: [number, number];
  /** Every kind of step, with the position of the step that calls it (-1 for the request). */
  steps: { name: string; calledBy: number }[];
  /** First 8 characters of each trace ID, enough to find it in the full recording. */
  ids: string[];
  /** One row per request: start in ms after `startedAt`, then step, start, duration, failed for each step. */
  requests: number[][];
}

export function packRun(traces: Trace[], faultWindow: [number, number]): PackedRun {
  const steps: PackedRun["steps"] = [];
  const startedAt = traces[0].startedAt;
  const requests = traces.map((trace) => {
    const row = [trace.startedAt - startedAt];
    const kindOf = new Map<string, number>();
    for (const span of trace.spans) {
      const calledBy = span.parentId === null ? -1 : kindOf.get(span.parentId)!;
      let kind = steps.findIndex((step) => step.name === span.name && step.calledBy === calledBy);
      if (kind < 0) kind = steps.push({ name: span.name, calledBy }) - 1;
      if ([...kindOf.values()].includes(kind)) throw Error(`"${span.name}" ran twice in one request`);
      kindOf.set(span.id, kind);
      row.push(kind, Math.round(span.start * TICKS_PER_MS), Math.round(span.duration * TICKS_PER_MS), Number(span.failed));
    }
    return row;
  });
  const ids = traces.map((trace) => trace.id.slice(0, 8));
  if (new Set(ids).size !== ids.length) throw Error("Two trace IDs share their first 8 characters");
  return { startedAt, faultWindow, steps, ids, requests };
}

export function unpackRun(run: PackedRun): Trace[] {
  return run.requests.map((row, index) => {
    const spans = [];
    for (let i = 1; i < row.length; i += NUMBERS_PER_STEP) {
      const [kind, start, duration, failed] = row.slice(i, i + NUMBERS_PER_STEP);
      const { name, calledBy } = run.steps[kind];
      spans.push({
        id: String(kind),
        parentId: calledBy < 0 ? null : String(calledBy),
        name,
        start: start / TICKS_PER_MS,
        duration: duration / TICKS_PER_MS,
        failed: failed === 1,
      });
    }
    return { id: run.ids[index], startedAt: run.startedAt + row[0], spans: orderAsTree(spans) };
  });
}
