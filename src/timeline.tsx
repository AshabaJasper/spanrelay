import { ChevronLeft, ChevronRight } from "lucide-react";
import { axisMarks, countMarks, formatDuration, formatElapsed } from "./format";
import type { Bucket } from "./telemetry";
import { useWidth } from "./ui";

const LEFT = 72;
const RIGHT = 4;
const SPEED_TOP = 26;
const SPEED_HEIGHT = 110;
const COUNT_TOP = 178;
const COUNT_HEIGHT = 90;
const HEIGHT = COUNT_TOP + COUNT_HEIGHT + 24;

interface Props {
  buckets: Bucket[];
  selected: number;
  onSelect: (index: number) => void;
  faultWindow?: [number, number];
}

/** Two charts that share one time axis: how slow requests were, and how many failed. */
export function Timeline({ buckets, selected, onSelect, faultWindow }: Props) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const plotWidth = Math.max(0, width - LEFT - RIGHT);
  const columnWidth = plotWidth / buckets.length;
  const runStart = buckets[0].startedAt;
  const bucketWidth = buckets[0].width;
  const xOfTime = (time: number) => LEFT + ((time - runStart) / bucketWidth) * columnWidth;
  const xOfColumn = (index: number) => LEFT + index * columnWidth;

  const slowest = Math.max(...buckets.map((bucket) => bucket.summary.p95 ?? 0), 1);
  const busiest = Math.max(...buckets.map((bucket) => bucket.summary.count));
  const yOfSpeed = (ms: number) => SPEED_TOP + SPEED_HEIGHT * (1 - ms / slowest);
  const yOfCount = (count: number) => COUNT_TOP + COUNT_HEIGHT * (1 - count / busiest);
  const barWidth = Math.max(1, columnWidth - (columnWidth > 6 ? 2 : 0.5));

  const elapsed = (index: number) => formatElapsed(index * bucketWidth, bucketWidth);
  const last = buckets.length - 1;
  const labelEvery = Math.max(1, Math.ceil(76 / Math.max(columnWidth, 0.1) / 6) * 6);

  // Takes a pointer event or a click: both carry the position and the chart.
  function selectAt(event: { clientX: number; currentTarget: SVGSVGElement }) {
    const x = event.clientX - event.currentTarget.getBoundingClientRect().left - LEFT;
    onSelect(Math.min(last, Math.max(0, Math.floor(x / columnWidth))));
  }

  const { summary } = buckets[selected];
  return (
    <div className="timeline">
      <div ref={ref}>
        <svg
          width={width}
          height={HEIGHT}
          aria-hidden="true"
          // Only a mouse scrubs. A finger or a pen may be starting a scroll, so they select on a tap (the click below).
          onPointerDown={(event) => {
            if (event.pointerType !== "mouse") return;
            event.currentTarget.setPointerCapture(event.pointerId);
            selectAt(event);
          }}
          // Scrub only while this chart holds the pointer, so a drag that began elsewhere passes over it.
          onPointerMove={(event) => {
            if (event.pointerType === "mouse" && event.buttons === 1 && event.currentTarget.hasPointerCapture(event.pointerId)) selectAt(event);
          }}
          onClick={selectAt}
        >
          {[[SPEED_TOP, SPEED_HEIGHT], [COUNT_TOP, COUNT_HEIGHT]].map(([top, height]) => (
            <g key={top}>
              {faultWindow && (
                <rect
                  className="fault-window"
                  x={xOfTime(faultWindow[0])}
                  width={Math.max(0, xOfTime(faultWindow[1]) - xOfTime(faultWindow[0]))}
                  y={top - 6}
                  height={height + 6}
                />
              )}
              <rect className="selected-column" x={xOfColumn(selected)} width={columnWidth} y={top - 6} height={height + 6} />
            </g>
          ))}

          <text className="lane-title" x={0} y={12}>Wait time: 19 of 20 requests were faster than this</text>
          {axisMarks(slowest, 3).map((mark) => (
            <g key={mark}>
              <line x1={LEFT} x2={width - RIGHT} y1={yOfSpeed(mark)} y2={yOfSpeed(mark)} />
              <text x={LEFT - 8} y={yOfSpeed(mark) + 4} textAnchor="end">{formatDuration(mark)}</text>
            </g>
          ))}
          {buckets.map((bucket, index) =>
            bucket.summary.p95 === null ? null : (
              <rect
                key={index}
                className="speed-mark"
                x={xOfColumn(index) + (columnWidth - barWidth) / 2}
                width={barWidth}
                y={yOfSpeed(bucket.summary.p95) - 1.5}
                height={3}
              />
            ),
          )}

          <text className="lane-title" x={0} y={COUNT_TOP - 14}>Requests: answered and failed</text>
          {countMarks(busiest, 2).map((mark) => (
            <g key={mark}>
              <line x1={LEFT} x2={width - RIGHT} y1={yOfCount(mark)} y2={yOfCount(mark)} />
              <text x={LEFT - 8} y={yOfCount(mark) + 4} textAnchor="end">{mark}</text>
            </g>
          ))}
          {buckets.map(({ summary: { count, failed } }, index) => {
            const x = xOfColumn(index) + (columnWidth - barWidth) / 2;
            const answered = count - failed;
            return (
              <g key={index}>
                <rect className="answered" x={x} width={barWidth} y={yOfCount(count)} height={(answered / busiest) * COUNT_HEIGHT} />
                <rect className="failed" x={x} width={barWidth} y={yOfCount(failed)} height={(failed / busiest) * COUNT_HEIGHT} />
              </g>
            );
          })}
          {buckets.map((_, index) =>
            index % labelEvery === 0 && xOfColumn(index) < width - 40 ? (
              <text key={index} x={xOfColumn(index)} y={HEIGHT - 4}>{elapsed(index)}</text>
            ) : null,
          )}
        </svg>
      </div>
      <ul className="legend">
        <li><i className="key answered" /> Answered</li>
        <li><i className="key failed" /> Failed</li>
        {faultWindow && <li><i className="key fault" /> Fault switched on</li>}
        <li><i className="key selected" /> The slice you are looking at</li>
      </ul>
      <div className="seek">
        <button type="button" aria-label="Previous slice" disabled={selected === 0} onClick={() => onSelect(selected - 1)}>
          <ChevronLeft size={20} aria-hidden="true" />
        </button>
        <input
          type="range"
          aria-label="Slice of the run"
          min={0}
          max={last}
          value={selected}
          disabled={last === 0}
          aria-valuetext={`${elapsed(selected)} into the run, ${summary.failed} of ${summary.count} requests failed`}
          onChange={(event) => onSelect(Number(event.target.value))}
        />
        <button type="button" aria-label="Next slice" disabled={selected === last} onClick={() => onSelect(selected + 1)}>
          <ChevronRight size={20} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
