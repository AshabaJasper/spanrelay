// Pure functions that turn traces into the numbers and shapes the page draws.
// Nothing here touches the browser, so the tests and the README report use the same code.

/** One timed step of one request. Times are milliseconds from the start of the request. */
export interface Span {
  id: string;
  /** Id of the step that called this one. Null for the request itself. */
  parentId: string | null;
  name: string;
  start: number;
  duration: number;
  failed: boolean;
  /** How many callers sit above this step. The request itself is 0. */
  depth: number;
}

/** Every step of one request. `spans[0]` is always the request itself (the root). */
export interface Trace {
  id: string;
  /** Start of the request, in milliseconds since 1970. */
  startedAt: number;
  spans: Span[];
}

export interface Summary {
  count: number;
  failed: number;
  failureRate: number;
  burnRate: number;
  p95: number | null;
}

export interface Bucket {
  startedAt: number;
  width: number;
  traces: Trace[];
  summary: Summary;
}

/** The promise the service makes: 99 of every 100 requests succeed. */
export const SUCCESS_TARGET = 0.99;

export const requestDuration = (trace: Trace) => trace.spans[0].duration;
export const requestFailed = (trace: Trace) => trace.spans[0].failed;

/** Put each step directly after the step that called it, and record its depth. */
export function orderAsTree(spans: Omit<Span, "depth">[]): Span[] {
  const childrenOf = new Map<string | null, Omit<Span, "depth">[]>();
  for (const span of spans) {
    const siblings = childrenOf.get(span.parentId) ?? [];
    siblings.push(span);
    childrenOf.set(span.parentId, siblings);
  }
  for (const siblings of childrenOf.values())
    siblings.sort((a, b) => a.start - b.start);

  const ordered: Span[] = [];
  const stack = (childrenOf.get(null) ?? []).map((span) => ({ span, depth: 0 })).reverse();
  while (stack.length) {
    const { span, depth } = stack.pop()!;
    ordered.push({ ...span, depth });
    const children = childrenOf.get(span.id) ?? [];
    for (let i = children.length - 1; i >= 0; i--) stack.push({ span: children[i], depth: depth + 1 });
  }
  return ordered;
}

/** Nearest-rank percentile: the smallest value that at least `share` of the values do not exceed. */
export function percentile(values: number[], share: number): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  // Rounding first stops a product such as 19.000000000000004 from skipping a rank.
  const rank = Math.ceil(Number((sorted.length * share).toFixed(9)));
  return sorted[Math.max(rank, 1) - 1] ?? null;
}

export function summarize(traces: Trace[], target = SUCCESS_TARGET): Summary {
  if (!(target > 0 && target < 1)) throw Error("The target must be between 0 and 1");
  const failed = traces.filter(requestFailed).length;
  const failureRate = traces.length ? failed / traces.length : 0;
  return {
    count: traces.length,
    failed,
    failureRate,
    burnRate: failureRate / (1 - target),
    p95: percentile(traces.map(requestDuration), 0.95),
  };
}

/** Split a run into equal slices of time. A request belongs to the slice it started in. */
export function splitIntoBuckets(traces: Trace[], fixedWidth?: number, maxBuckets = 60): Bucket[] {
  if (!traces.length) throw Error("There are no requests to group");
  let first = Infinity;
  let last = -Infinity;
  for (const { startedAt } of traces) {
    first = Math.min(first, startedAt);
    last = Math.max(last, startedAt);
  }
  // Aim for about five requests a slice, so a short file is not cut into slices that are mostly empty.
  const wanted = Math.min(maxBuckets, Math.max(1, Math.ceil(traces.length / 5)));
  const width = fixedWidth ?? Math.max(1, Math.ceil((last - first + 1) / wanted));
  const groups = Array.from(
    { length: Math.floor((last - first) / width) + 1 },
    () => [] as Trace[],
  );
  for (const trace of traces)
    groups[Math.floor((trace.startedAt - first) / width)].push(trace);
  return groups.map((group, index) => ({
    startedAt: first + index * width,
    width,
    traces: group,
    summary: summarize(group),
  }));
}

/** The bucket with the most failures. If nothing failed, the bucket with the highest p95. */
export function worstBucketIndex(buckets: Bucket[]): number {
  let worst = 0;
  buckets.forEach(({ summary }, index) => {
    const best = buckets[worst].summary;
    const moreFailures = summary.failed - best.failed;
    if (moreFailures > 0 || (moreFailures === 0 && (summary.p95 ?? 0) > (best.p95 ?? 0)))
      worst = index;
  });
  return worst;
}

export const slowestFirst = (traces: Trace[]) =>
  [...traces].sort((a, b) => requestDuration(b) - requestDuration(a));

/** The request to look at first: the slowest one that failed, or the slowest one if none failed. */
export function mostTellingTrace(traces: Trace[]): Trace {
  const sorted = slowestFirst(traces);
  return sorted.find(requestFailed) ?? sorted[0];
}

/** A normal request: the successful one in the middle when they are sorted by duration. */
export function typicalTrace(traces: Trace[]): Trace {
  const succeeded = slowestFirst(traces.filter((trace) => !requestFailed(trace)));
  const candidates = succeeded.length ? succeeded : slowestFirst(traces);
  return candidates[Math.floor(candidates.length / 2)];
}

/**
 * Self time: how long a step was busy itself, not waiting for the steps it called.
 * It is the step's duration minus the time covered by at least one child, so
 * children that run in parallel are not subtracted twice.
 */
export function selfTimes(trace: Trace): number[] {
  const childrenOf = new Map<string, Span[]>();
  for (const span of trace.spans) {
    if (!span.parentId) continue;
    const siblings = childrenOf.get(span.parentId) ?? [];
    siblings.push(span);
    childrenOf.set(span.parentId, siblings);
  }
  return trace.spans.map((span) => {
    const spanEnd = span.start + span.duration;
    const children = [...(childrenOf.get(span.id) ?? [])].sort((a, b) => a.start - b.start);
    let covered = 0;
    let coveredUntil = span.start;
    for (const child of children) {
      const from = Math.max(child.start, coveredUntil);
      const to = Math.min(child.start + child.duration, spanEnd);
      if (to > from) {
        covered += to - from;
        coveredUntil = to;
      }
    }
    return Math.max(0, span.duration - covered);
  });
}

/** Position of the step that used the most time itself in one request. */
export function busiestSpanIndex(trace: Trace): number {
  const times = selfTimes(trace);
  return times.indexOf(Math.max(...times));
}

/**
 * Compare the busiest step of one request with the same step in another. A name can appear
 * several times in one request, so self times are added up per name on both sides.
 * `other` is null if the other request has no step with that name.
 */
export function compareBusiestStep(trace: Trace, other: Trace) {
  const { name } = trace.spans[busiestSpanIndex(trace)];
  const totalFor = (candidate: Trace) => {
    const times = selfTimes(candidate).filter((_, index) => candidate.spans[index].name === name);
    return times.length ? times.reduce((sum, time) => sum + time, 0) : null;
  };
  return { name, time: totalFor(trace)!, other: totalFor(other) };
}

/** Did the request end at this step? True if the step failed and nothing started after it. */
export function stoppedAtStep(trace: Trace, index: number): boolean {
  const step = trace.spans[index];
  const end = step.start + step.duration;
  return requestFailed(trace) && step.failed && trace.spans.every((span) => span === step || span.start < end);
}

export interface StepChange {
  name: string;
  /** Median self time in ordinary requests, in milliseconds. */
  normal: number;
  /** Median self time in the slowest 5% of requests, in milliseconds. */
  slow: number;
}

/**
 * Compare the slowest 5% of requests with the faster half, step by step.
 * The step whose own time grew the most comes first. The fault window is not an input:
 * the answer comes from the traces alone.
 */
export function rankStepsByGrowth(traces: Trace[]): StepChange[] {
  const sorted = slowestFirst(traces);
  const slowGroup = sorted.slice(0, Math.max(1, Math.floor(sorted.length * 0.05)));
  const normalGroup = sorted.slice(Math.floor(sorted.length / 2));
  const slow = medianSelfTimeByStep(slowGroup);
  const normal = medianSelfTimeByStep(normalGroup);
  return [...slow]
    .map(([name, time]) => ({ name, normal: normal.get(name) ?? 0, slow: time }))
    .sort((a, b) => b.slow - b.normal - (a.slow - a.normal));
}

export function medianSelfTimeByStep(traces: Trace[]): Map<string, number> {
  const timesByStep = new Map<string, number[]>();
  for (const trace of traces) {
    const times = selfTimes(trace);
    trace.spans.forEach((span, index) => {
      const known = timesByStep.get(span.name) ?? [];
      known.push(times[index]);
      timesByStep.set(span.name, known);
    });
  }
  return new Map([...timesByStep].map(([name, times]) => [name, percentile(times, 0.5)!]));
}

export interface Segment {
  spanIndex: number;
  start: number;
  duration: number;
}

/**
 * Flatten a request into one line: at each moment, which step was doing the work?
 * That is the deepest step running at that moment.
 */
export function flattenToSegments(trace: Trace): Segment[] {
  const total = requestDuration(trace);
  const edges = new Set([0, total]);
  for (const { start, duration } of trace.spans)
    for (const edge of [start, start + duration]) if (edge > 0 && edge < total) edges.add(edge);
  const times = [...edges].sort((a, b) => a - b);

  const segments: Segment[] = [];
  for (let i = 0; i + 1 < times.length; i++) {
    const [from, to] = [times[i], times[i + 1]];
    let deepest = 0;
    trace.spans.forEach((span, index) => {
      const running = span.start <= from && span.start + span.duration >= to;
      if (running && span.depth > trace.spans[deepest].depth) deepest = index;
    });
    const previous = segments.at(-1);
    if (previous?.spanIndex === deepest) previous.duration += to - from;
    else segments.push({ spanIndex: deepest, start: from, duration: to - from });
  }
  return segments;
}
