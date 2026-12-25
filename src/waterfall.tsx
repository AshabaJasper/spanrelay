import { CircleX, Clock } from "lucide-react";
import type { CSSProperties } from "react";
import { axisMarks, formatDuration } from "./format";
import { busiestSpanIndex, type Trace } from "./telemetry";

const ROW_LIMIT = 100;

/** The stretch of time a set of requests needs, so they can share one scale. */
export function sharedRange(traces: Trace[]): [number, number] {
  let from = 0;
  let to = 0;
  for (const trace of traces)
    for (const { start, duration } of trace.spans) {
      from = Math.min(from, start);
      to = Math.max(to, start + duration);
    }
  return [from, to];
}

/** One row per step. Position is when it ran, length is how long, indent is who called it. */
export function Waterfall({ trace, range: [from, to] }: { trace: Trace; range: [number, number] }) {
  const length = to - from || 1;
  const percent = (ms: number) => (ms / length) * 100 + "%";
  const busiest = busiestSpanIndex(trace);
  const callers = new Set(trace.spans.map((span) => span.parentId));
  const nameOf = new Map(trace.spans.map((span) => [span.id, span.name]));
  const marks = axisMarks(to, 4);
  // Long traces are cut, but the row the notices talk about is always drawn.
  const rows = trace.spans.map((span, index) => ({ span, index })).filter(({ index }) => index < ROW_LIMIT || index === busiest);
  return (
    <div className="waterfall">
      <div className="axis" aria-hidden="true">
        {marks.map((mark) => (
          <span key={mark} style={{ left: percent(mark - from) }}>{formatDuration(mark)}</span>
        ))}
      </div>
      <ol>
        {rows.map(({ span, index }) => {
          const kind = index === busiest ? "hot" : callers.has(span.id) ? "caller" : "step";
          return (
            <li key={span.id} className={kind} style={{ "--depth": Math.min(span.depth, 8) } as CSSProperties}>
              <span className="step-name">
                {span.depth > 0 && <i className="elbow" aria-hidden="true" />}
                <span>
                  {span.name}
                  {span.parentId && <span className="sr-only">, called by {nameOf.get(span.parentId)}</span>}
                </span>
              </span>
              <span className="step-time">{formatDuration(span.duration)}</span>
              <span className="step-track">
                {marks.map((mark) => (
                  <i key={mark} className="grid-line" style={{ left: percent(mark - from) }} />
                ))}
                <i className="bar" style={{ left: percent(span.start - from), width: percent(span.duration) }} />
              </span>
              {(kind === "hot" || span.failed) && (
                <span className="step-tags">
                  {kind === "hot" && <span className="tag hot-tag"><Clock size={14} aria-hidden="true" /> Took the most time</span>}
                  {span.failed && <span className="tag failed-tag"><CircleX size={14} aria-hidden="true" /> Failed</span>}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {rows.length < trace.spans.length && (
        <p className="quiet">Showing {rows.length} of {trace.spans.length} steps: the first {ROW_LIMIT}{busiest >= ROW_LIMIT && ", and the one that took the most time"}.</p>
      )}
    </div>
  );
}

export function WaterfallLegend() {
  return (
    <ul className="legend">
      <li><i className="key hot" /> The step that took the most time itself</li>
      <li><i className="key step" /> Another step doing work</li>
      <li><i className="key caller" /> A step waiting for the steps indented under it</li>
    </ul>
  );
}
