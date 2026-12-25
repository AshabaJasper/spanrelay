import { Play } from "lucide-react";
import { useState, type CSSProperties } from "react";
import { formatDuration } from "./format";
import { busiestSpanIndex, flattenToSegments, requestDuration, requestFailed, type Trace } from "./telemetry";

/** Two requests drawn as one line each, on the same scale. Longer line, longer wait. */
export function Race({ normal, failed }: { normal: Trace; failed: Trace }) {
  const [playCount, setPlayCount] = useState(0);
  const longest = Math.max(requestDuration(normal), requestDuration(failed));
  return (
    <figure className="race">
      <figcaption>
        <span>Two requests on the same scale. Each block is one step, and longer means slower. Amber marks the step that took the most time.</span>
        <button type="button" onClick={() => setPlayCount(playCount + 1)}>
          <Play size={16} aria-hidden="true" /> Play at real speed
        </button>
      </figcaption>
      <Lane key={"normal" + playCount} title="A normal request" trace={normal} longest={longest} />
      <Lane key={"failed" + playCount} title="A failed request" trace={failed} longest={longest} />
    </figure>
  );
}

function Lane({ title, trace, longest }: { title: string; trace: Trace; longest: number }) {
  const total = requestDuration(trace);
  const busiest = busiestSpanIndex(trace);
  const outcome = requestFailed(trace) ? "then failed" : "then answered";
  const isLong = total > longest / 2;
  // Gaps between steps last a fraction of a millisecond. Drawn, they would only look like dirt.
  const visible = flattenToSegments(trace).filter(({ duration }) => duration > longest / 200);
  return (
    <div className="lane">
      <p>
        <strong>{title}</strong>
        <span>
          {formatDuration(total)}, {outcome}
        </span>
      </p>
      <div className="lane-track" aria-hidden="true">
        <div
          className="lane-bar"
          style={{ width: (total / longest) * 100 + "%", "--real-time": total + "ms" } as CSSProperties}
        >
          {visible.map((segment) => (
            <i
              key={segment.start}
              className={segment.spanIndex === busiest ? "hot" : ""}
              style={{ flexGrow: segment.duration }}
            >
              {isLong && segment.spanIndex === busiest && (
                <span>
                  {trace.spans[busiest].name} <b>{formatDuration(segment.duration)}</b>
                </span>
              )}
            </i>
          ))}
        </div>
      </div>
    </div>
  );
}
