import type { Trace } from "./telemetry.ts";

type Raw = {
  id: string;
  parent: string;
  start: bigint;
  end: bigint;
  name: string;
  error: boolean;
};
function hex(raw: unknown, width: number) {
  if (
    typeof raw !== "string" ||
    raw.length !== width ||
    !/^[0-9a-f]+$/i.test(raw) ||
    /^0+$/.test(raw)
  )
    throw Error("Invalid hex trace or span ID");
  return raw.toLowerCase();
}
function nano(raw: unknown) {
  if (
    typeof raw !== "string" ||
    !/^\d{1,20}$/.test(raw) ||
    BigInt(raw) > 18446744073709551615n
  )
    throw Error("Use decimal string timestamps in nanoseconds");
  return BigInt(raw);
}

// This viewer accepts complete, synchronous trees. Don't guess a root for sampled fragments.
function tree(id: string, rows: Raw[]): Trace {
  const lookup = new Map(rows.map((r) => [r.id, r]));
  const roots = rows.filter((r) => !r.parent);
  if (roots.length !== 1 || lookup.size !== rows.length || rows.length > 128)
    throw Error("Expect one root and at most 128 distinct spans per trace");
  const root = roots[0];
  for (const row of rows) {
    let cursor = row;
    for (let depth = 0; cursor.parent; depth++) {
      const parent = lookup.get(cursor.parent);
      if (
        !parent ||
        depth >= rows.length ||
        cursor.start < parent.start ||
        cursor.end > parent.end
      )
        throw Error("Missing, cyclic or overlapping parent boundary");
      cursor = parent;
    }
  }
  const sorted = [
    root,
    ...rows.filter((r) => r !== root).sort((a, b) => Number(a.start - b.start)),
  ];
  return {
    id,
    at: Number(root.start / 1000000n),
    spans: sorted.map((s) => ({
      name: s.name,
      error: s.error,
      start: Number(s.start - root.start) / 1e6,
      duration: Number(s.end - s.start) / 1e6,
    })),
  };
}
export function parseOtlp(input: string): Trace[] {
  const parsed = JSON.parse(input);
  const groups = new Map<string, Raw[]>();
  let count = 0;
  for (const resource of parsed.resourceSpans) {
    for (const scope of resource.scopeSpans) {
      for (const s of scope.spans) {
        if (++count > 10000) throw Error("Limit exceeded (10,000 spans)");
        const id = hex(s.traceId, 32);
        const start = nano(s.startTimeUnixNano),
          end = nano(s.endTimeUnixNano);
        if (
          end <= start ||
          typeof s.name !== "string" ||
          !s.name.trim() ||
          s.name.length > 160 ||
          ![0, 1, 2].includes(s.status?.code ?? 0)
        )
          throw Error("Check span name, duration or status");
        const rows = groups.get(id) ?? [];
        rows.push({
          id: hex(s.spanId, 16),
          parent:
            s.parentSpanId == null || s.parentSpanId === ""
              ? ""
              : hex(s.parentSpanId, 16),
          start,
          end,
          name: s.name,
          error: s.status?.code === 2,
        });
        groups.set(id, rows);
      }
    }
  }
  if (!count) throw Error("No spans found");
  return [...groups.entries()]
    .map(([id, rows]) => tree(id, rows))
    .sort((a, b) => a.at - b.at);
}
