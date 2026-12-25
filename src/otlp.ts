// Reads traces in OTLP JSON, the file format of the OpenTelemetry project.
// Accepts one JSON document, or JSON Lines (one document per line).
import { orderAsTree, type Span, type Trace } from "./telemetry.ts";

export const MAX_FILE_BYTES = 20_000_000;
export const MAX_SPANS = 50_000;
export const MAX_SPANS_PER_TRACE = 2_000;
export const FILE_TYPES = [".json", ".jsonl", ".ndjson"];

export interface ImportResult {
  traces: Trace[];
  /** Plain sentences about anything that was skipped or looked odd. */
  notes: string[];
}

interface RawSpan {
  id: string;
  parentId: string;
  name: string;
  start: bigint;
  end: bigint;
  failed: boolean;
}

/** Cheap checks before the file is read. Returns the problem, or null. */
export function checkFile(name: string, bytes: number): string | null {
  if (!FILE_TYPES.some((type) => name.toLowerCase().endsWith(type)))
    return `"${name}" is not a trace file. Choose a file that ends in .json, .jsonl or .ndjson.`;
  if (bytes === 0) return `"${name}" is empty.`;
  if (bytes > MAX_FILE_BYTES)
    return `"${name}" is ${(bytes / 1e6).toFixed(1)} MB. The limit is ${MAX_FILE_BYTES / 1e6} MB, so export a shorter time range.`;
  return null;
}

export function parseOtlp(text: string): ImportResult {
  const { documents, skipped } = findTraceDocuments(readDocuments(text));
  // A bad span spoils only its own trace, so problems are kept next to the spans.
  const spansByTrace = new Map<string, { spans: RawSpan[]; problem?: string }>();
  let spanCount = 0;
  for (const span of listSpans(documents)) {
    if (++spanCount > MAX_SPANS)
      throw Error(`The file has more than ${MAX_SPANS.toLocaleString("en-GB")} spans. Export a shorter time range.`);
    const traceId = String(span.traceId).toLowerCase();
    const group = spansByTrace.get(traceId) ?? { spans: [] };
    spansByTrace.set(traceId, group);
    try {
      readId(span.traceId, 32, "traceId");
      group.spans.push(readSpan(span));
    } catch (error) {
      group.problem ??= (error as Error).message;
    }
  }
  if (!spanCount) throw Error("The file is valid but contains no spans.");

  const traces: Trace[] = [];
  const problems: string[] = [];
  let adoptedRoots = 0;
  let outsideParent = 0;
  for (const [traceId, { spans, problem }] of spansByTrace) {
    const built = problem ?? buildTrace(traceId, spans);
    if (typeof built === "string") {
      problems.push(built);
      continue;
    }
    traces.push(built.trace);
    if (built.adoptedRoot) adoptedRoots++;
    outsideParent += built.outsideParent;
  }
  if (!traces.length) throw Error(`No complete trace found. First problem: ${problems[0]}`);

  const notes: string[] = [];
  if (skipped) notes.push(`Skipped ${plural(skipped, "part")} of the file with no traces, such as metrics or logs.`);
  if (problems.length)
    notes.push(`Skipped ${problems.length} of ${spansByTrace.size} traces. First problem: ${problems[0]}`);
  if (adoptedRoots)
    notes.push(`In ${plural(adoptedRoots, "trace")} the first step was called by something that is not in this file. That first step is treated as the request.`);
  if (outsideParent)
    notes.push(`${plural(outsideParent, "step")} ran outside the time of the step that called it. This happens when clocks differ or work continues in the background. Bars are drawn at the recorded times.`);
  return { traces: traces.sort((a, b) => a.startedAt - b.startedAt), notes };
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function readDocuments(text: string): unknown[] {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw Error("The file is empty.");
  try {
    return [JSON.parse(trimmed)];
  } catch {
    // Not one document. Try one document per line before giving up.
  }
  return trimmed.split(/\r?\n/).flatMap((line, index) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line)];
    } catch {
      throw Error(
        index === 0
          ? "This is not valid JSON or JSON Lines."
          : `Line ${index + 1} is not valid JSON. The file may be cut short.`,
      );
    }
  });
}

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function listOf(owner: JsonObject, key: string): JsonObject[] {
  const value = owner[key] ?? [];
  if (!Array.isArray(value) || !value.every(isObject))
    throw Error(`This is JSON, but not an OTLP trace export: "${key}" should be a list of objects.`);
  return value;
}

/** A file may mix traces with metrics and logs. Keep the documents that hold traces. */
function findTraceDocuments(all: unknown[]) {
  const documents = all.filter((document): document is JsonObject => isObject(document) && "resourceSpans" in document);
  if (!documents.length)
    throw Error('This is JSON, but not an OTLP trace export: "resourceSpans" is missing.');
  return { documents, skipped: all.length - documents.length };
}

function* listSpans(documents: JsonObject[]) {
  for (const document of documents) {
    for (const resource of listOf(document, "resourceSpans"))
      for (const scope of listOf(resource, "scopeSpans")) yield* listOf(scope, "spans");
  }
}

function readId(value: unknown, length: number, field: string): string {
  if (typeof value !== "string" || value.length !== length || !/^[0-9a-f]+$/i.test(value) || /^0+$/.test(value))
    throw Error(`A span has a bad ${field}. It should be ${length} hex characters.`);
  return value.toLowerCase();
}

// Nanoseconds since 1970 do not fit in a JavaScript number, so they stay as BigInt
// until they have been turned into a small offset from the start of the request.
function readNanoseconds(value: unknown, field: string): bigint {
  if (typeof value !== "string" || !/^\d{1,20}$/.test(value))
    throw Error(`A span has a bad ${field}. It should be a string of digits (nanoseconds since 1970).`);
  const time = BigInt(value);
  if (time > 18_446_744_073_709_551_615n) throw Error(`A span has a ${field} that does not fit in 64 bits.`);
  return time;
}

function readSpan(span: JsonObject): RawSpan {
  const name = span.name;
  if (typeof name !== "string" || !name.trim()) throw Error("A span has no name.");
  const start = readNanoseconds(span.startTimeUnixNano, "startTimeUnixNano");
  const end = readNanoseconds(span.endTimeUnixNano, "endTimeUnixNano");
  if (end < start) throw Error(`The span "${name.slice(0, 60)}" ends before it starts.`);
  const statusCode = isObject(span.status) ? span.status.code : undefined;
  return {
    id: readId(span.spanId, 16, "spanId"),
    parentId: span.parentSpanId ? readId(span.parentSpanId, 16, "parentSpanId") : "",
    name: name.slice(0, 160),
    start,
    end,
    failed: statusCode === 2 || statusCode === "STATUS_CODE_ERROR",
  };
}

/** Returns the trace, or a sentence that says why it cannot be drawn. */
function buildTrace(traceId: string, rawSpans: RawSpan[]) {
  const label = `trace ${traceId.slice(0, 8)}`;
  if (rawSpans.length > MAX_SPANS_PER_TRACE)
    return `${label} has more than ${MAX_SPANS_PER_TRACE.toLocaleString("en-GB")} spans.`;
  const byId = new Map(rawSpans.map((span) => [span.id, span]));
  if (byId.size !== rawSpans.length) return `${label} has the same span ID twice.`;

  // A root has no parent, or a parent that is not in this file.
  const roots = rawSpans.filter((span) => !byId.has(span.parentId));
  if (!roots.length) return `${label} has steps that call each other in a circle.`;
  if (roots.length > 1)
    return `${label} has ${roots.length} separate starting points, so some steps are missing.`;
  const root = roots[0];

  const toMs = (nanoseconds: bigint) => Number(nanoseconds) / 1e6;
  const spans: Omit<Span, "depth">[] = rawSpans.map((span) => ({
    id: span.id,
    parentId: span === root ? null : span.parentId,
    name: span.name,
    start: toMs(span.start - root.start),
    duration: toMs(span.end - span.start),
    failed: span.failed,
  }));
  const ordered = orderAsTree(spans);
  if (ordered.length !== spans.length) return `${label} has steps that call each other in a circle.`;

  const outsideParent = rawSpans.filter((span) => {
    const parent = byId.get(span.parentId);
    return parent && (span.start < parent.start || span.end > parent.end);
  }).length;
  const trace: Trace = { id: traceId, startedAt: Number(root.start / 1_000_000n), spans: ordered };
  return { trace, adoptedRoot: root.parentId !== "", outsideParent };
}
