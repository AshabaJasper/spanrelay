import { useEffect, useState, useMemo, useRef } from "react";
import { createRoot } from "react-dom/client";
import { ChevronsRight, Pause, Play, Upload } from "lucide-react";
import { Frame, Stats, fmt, pct } from "./ui";
import {
  buckets,
  simulate,
  scenarios,
  summarize,
  type Trace,
} from "./telemetry";
import { parseOtlp } from "./otlp";
import "./monitor.css";

const ms = (n: number) =>
  n > 10 ? fmt(n) : Number(n.toPrecision(3)).toString();

function Waterfall({ trace }: { trace: Trace }) {
  const total = trace.spans[0].duration;
  return (
    <div className="waterfall">
      <div className="span axis">
        <span>{trace.spans[0].error ? "Failed" : "Completed"}</span>
        <span>Duration</span>
        <div className="row between">
          {[0, 0.25, 0.5, 0.75, 1].map((x) => (
            <span key={x}>{ms(total * x)}</span>
          ))}
        </div>
      </div>
      {trace.spans.map((s, i) => (
        <div className="span" key={i}>
          <span title={s.name}>
            {i > 0 ? "└ " : ""}
            {s.name}
            {s.error ? " ×" : ""}
          </span>
          <span>{ms(s.duration)} ms</span>
          <div
            className="track"
            title={
              "Start " + ms(s.start) + " ms · " + (s.error ? "Error" : "OK")
            }
          >
            <i
              className={
                s.error ? "fault" : !i ? "root" : i % 2 ? "violet" : "amber"
              }
              style={{
                marginLeft: pct(s.start / total),
                width: pct(s.duration / total),
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

function App() {
  const [scenario, choose] = useState(0),
    [index, seek] = useState(24),
    [ordinal, select] = useState(0);
  const [running, play] = useState(false),
    [custom, load] = useState<Trace[] | null>(null);
  const [error, fail] = useState(""),
    input = useRef<HTMLInputElement>(null);
  const traces = useMemo(
    () => custom ?? simulate(scenario),
    [custom, scenario],
  );
  const frames = useMemo(
    () => buckets(traces, 60, custom ? undefined : 20000),
    [traces, custom],
  );
  const summary = useMemo(() => summarize(traces), [traces]);
  const max = Math.max(...frames.map((b) => b.items.length)),
    frame = frames[index];
  const last = frames.length - 1;
  const time = (at: number) => {
    const iso = new Date(at).toISOString();
    if (custom) {
      const crossesDay =
        Math.floor(frames[0].at / 86400000) !==
        Math.floor(frames[last].at / 86400000);
      return iso
        .slice(crossesDay ? 0 : 11, frame.width < 1000 ? 23 : 19)
        .replace("T", " ");
    }
    return iso.slice(11, 19);
  };
  const ordered = useMemo(
    () =>
      [...frame.items].sort(
        (a, b) => b.spans[0].duration - a.spans[0].duration,
      ),
    [frame],
  );
  function jump(n: number) {
    select(0);
    seek(n);
    play(false);
  }
  useEffect(() => {
    if (!running) return;
    const t = setTimeout(() => {
      if (index >= last) play(false);
      else {
        seek(index + 1);
        select(0);
      }
    }, 650);
    return () => clearTimeout(t);
  }, [running, index, last]);
  async function upload(f: File) {
    try {
      if (f.size > 5000000) throw Error("Use an export smaller than 5 MB.");
      load(parseOtlp(await f.text()));
      fail("");
      jump(0);
    } catch (err) {
      fail(
        "Invalid OTLP JSON. " +
          (err instanceof Error ? err.message : "Check the export."),
      );
    }
  }
  return (
    <Frame
      icon={<ChevronsRight size={31} strokeWidth={4} />}
      source={custom ? "Local OTLP · UTC" : "Simulated document intake · UTC"}
    >
      <div className="title">
        <h1>Incident replay</h1>
        <div className="row wrap">
          <button
            className="primary"
            disabled={!last}
            aria-label={running ? "Pause" : "Play"}
            onClick={() => {
              if (index === last) jump(0);
              play(!running);
            }}
          >
            {running ? (
              <Pause size={19} fill="currentColor" />
            ) : (
              <Play size={19} fill="currentColor" />
            )}
          </button>
          <select
            aria-label="Scenario"
            value={custom ? -1 : scenario}
            onChange={(e) => {
              choose(+e.target.value);
              load(null);
              fail("");
              jump(24);
            }}
          >
            {custom && (
              <option disabled value={-1}>
                Imported run
              </option>
            )}
            {scenarios.map((s, i) => (
              <option key={s} value={i}>
                {s}
              </option>
            ))}
          </select>
          <input
            type="file"
            hidden
            accept=".json"
            ref={input}
            onChange={(e) => {
              if (e.target.files?.[0]) void upload(e.target.files[0]);
              e.target.value = "";
            }}
          />
          <button onClick={() => input.current?.click()}>
            <Upload size={17} />
            OTLP
          </button>
        </div>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <p className="scope">
        {custom ? "Imported traces" : "Simulated document intake"} · Entire run
      </p>
      <Stats
        values={[
          ["Requests", fmt(summary.count)],
          ["Error rate", pct(summary.rate)],
          ["P95 latency", ms(summary.p95!) + " ms"],
        ]}
      />
      <div className="row between wrap caption">
        <div className="row">
          <i className="root" />
          Succeeded &nbsp; <i className="fault" />
          Failed
        </div>
        <span>
          99% availability target · <b>{summary.burn.toFixed(1)}×</b> budget
          burn
        </span>
      </div>
      <div className="hist">
        <div className="scale">
          {[1, 0.75, 0.5, 0.25, 0].map((q) => (
            <span key={q}>{Math.round(max * q)}</span>
          ))}
        </div>
        <div className="bars">
          {frames.map(({ items, summary: s, at }, i) => (
            <button
              key={i}
              aria-label={
                time(at) +
                " · " +
                items.length +
                " requests · " +
                s.failed +
                " errors"
              }
              title={time(at) + " · " + s.failed + " failed / " + s.count}
              aria-pressed={i === index}
              onClick={() => jump(i)}
            >
              <i className="fault" style={{ height: pct(s.failed / max) }} />
              <i
                className="root"
                style={{ height: pct((s.count - s.failed) / max) }}
              />
            </button>
          ))}
        </div>
      </div>
      {last > 0 && (
        <div className="row seek">
          <span>{time(frame.at)}</span>
          <input
            aria-label="Time bucket"
            type="range"
            min={0}
            max={last}
            value={index}
            onChange={(e) => jump(+e.target.value)}
          />
          <span>{time(frames[last].at)}</span>
        </div>
      )}
      <p className="window" aria-live="polite">
        {time(frame.at)} UTC · {fmt(frame.width)} ms window ·{" "}
        <strong>
          {frame.summary.p95 === null
            ? "No requests"
            : "P95 " + ms(frame.summary.p95) + " ms"}
        </strong>{" "}
        · {frame.summary.failed} failed / {ordered.length} requests
      </p>
      <section>
        <div className="row between wrap">
          <h2>Distributed trace</h2>
          <div className="row wrap">
            {!!ordered.length && (
              <select
                aria-label="Trace by duration"
                value={ordinal}
                onChange={(e) => {
                  play(false);
                  select(+e.target.value);
                }}
              >
                {ordered.map((t, i) => (
                  <option key={t.id} value={i}>
                    {i === 0 ? "Slowest · " : ""}
                    {t.id} · {ms(t.spans[0].duration)} ms
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
        {ordered[ordinal] ? (
          <Waterfall trace={ordered[ordinal]} />
        ) : (
          <p>This bucket is empty. Select a populated bar.</p>
        )}
      </section>
    </Frame>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
