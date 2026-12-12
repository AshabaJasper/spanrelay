export interface Span {
  name: string;
  start: number;
  duration: number;
  error: boolean;
}
export interface Trace {
  id: string;
  at: number;
  spans: Span[];
}
export function summarize(traces: Trace[], target = 0.99) {
  if (target <= 0 || target >= 1 || !Number.isFinite(target))
    throw Error("Invalid objective");
  const times = traces.map((t) => t.spans[0].duration).sort((a, b) => a - b);
  const failed = traces.filter((t) => t.spans[0].error).length;
  const rate = traces.length ? failed / traces.length : 0;
  return {
    count: traces.length,
    failed,
    rate,
    burn: rate / (1 - target),
    p95: times[Math.ceil(times.length * 0.95) - 1] ?? null,
  };
}
export function buckets(traces: Trace[], count = 60, fixedMs?: number) {
  if (!traces.length || !Number.isInteger(count) || count < 1)
    throw Error("No time range");
  const start = Math.min(...traces.map((t) => t.at)),
    end = Math.max(...traces.map((t) => t.at));
  const width = fixedMs ?? Math.max(1, Math.ceil((end - start + 1) / count));
  if (!Number.isSafeInteger(width) || width < 1 || width * count <= end - start)
    throw Error("Invalid bucket width");
  const bins = Array.from({ length: count }, () => [] as Trace[]);
  for (const trace of traces)
    bins[Math.floor((trace.at - start) / width)].push(trace);
  // Avoid padding a short export with dozens of empty future frames.
  const used = Math.floor((end - start) / width) + 1;
  return bins.slice(0, used).map((items, i) => ({
    items,
    at: start + i * width,
    width,
    summary: summarize(items),
  }));
}
export const scenarios = ["OCR timeout", "Slow archive", "Healthy traffic"];
export function simulate(scenario: number): Trace[] {
  let state = 778;
  function random() {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  }
  const traces: Trace[] = [];
  for (let i = 0; i < 60; i++) {
    const load = scenario === 2 ? 0 : Math.exp(-(((i - 24) / 5) ** 2));
    const count = Math.round(32 + random() * 7 + 59 * load);
    for (let j = 0; j < count; j++) {
      const auth = 12 + Math.round(14 * random()),
        decode = 45 + Math.round(40 * random());
      const fault = random() < load * 0.46 && scenario === 0;
      const ocr = fault
        ? 1100
        : Math.round(136 + random() * 103 + (scenario === 0 ? load * 284 : 0));
      const metadata = 35 + Math.round(random() * 91);
      const store =
        32 + Math.round(random() * 56 + (scenario === 1 ? load * 810 : 0));
      const fork = auth + decode;
      const join = fork + Math.max(ocr, metadata);
      const duration = join + (fault ? 0 : store) + 9;
      const spans: Span[] = [
        { name: "POST /intake", start: 0, duration, error: fault },
        { name: "auth.verify", start: 0, duration: auth, error: false },
        { name: "pdf.decode", start: auth, duration: decode, error: false },
        { name: "ocr.extract", start: fork, duration: ocr, error: fault },
        {
          name: "metadata.read",
          start: fork,
          duration: metadata,
          error: false,
        },
        ...(fault
          ? []
          : [
              {
                name: "archive.write",
                start: join,
                duration: store,
                error: false,
              },
            ]),
      ];
      traces.push({
        id: "D-" + (10000 + traces.length),
        at:
          Date.UTC(2026, 0, 10, 10) +
          i * 20000 +
          Math.floor((20000 * j) / count),
        spans,
      });
    }
  }
  return traces;
}
