import { FolderOpen, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import sampleTrace from "../recordings/sample.otlp.jsonl?raw";
import { recordedRun, type Dataset } from "./dataset";
import { formatCount, formatDuration, formatElapsed, formatPercent } from "./format";
import { checkFile, FILE_TYPES, parseOtlp } from "./otlp";
import {
  busiestSpanIndex,
  compareBusiestStep,
  mostTellingTrace,
  requestDuration,
  requestFailed,
  slowestFirst,
  splitIntoBuckets,
  stoppedAtStep,
  summarize,
  typicalTrace,
  worstBucketIndex,
  type Summary,
} from "./telemetry";
import { Timeline } from "./timeline";
import { sharedRange, Waterfall, WaterfallLegend } from "./waterfall";

const MENU_LIMIT = 200;

type Panel = "timeline" | "request";

export function Explorer() {
  const [dataset, setDataset] = useState<Dataset>(recordedRun);
  const [bucketIndex, setBucketIndex] = useState(0);
  const [chosenTraceId, setChosenTraceId] = useState<string | null>(null);
  const [showNormal, setShowNormal] = useState(false);
  const [notice, setNotice] = useState<{ panel: Panel; text: string } | null>(null);
  const [importError, setImportError] = useState("");
  const [importNotes, setImportNotes] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const timelinePanel = useRef<HTMLDivElement>(null);
  const requestPanel = useRef<HTMLDivElement>(null);
  // Counts imports, so a slow file read cannot overwrite a newer choice.
  const importNumber = useRef(0);

  const { traces } = dataset;
  const buckets = useMemo(() => splitIntoBuckets(traces, dataset.bucketWidth), [traces, dataset]);
  const wholeRun = useMemo(() => summarize(traces), [traces]);
  const normal = useMemo(() => typicalTrace(traces), [traces]);
  const bucket = buckets[bucketIndex];
  const choices = useMemo(() => slowestFirst(bucket.traces), [bucket]);
  const trace = choices.find(({ id }) => id === chosenTraceId) ?? choices[0];
  // One slice of an imported file can hold thousands of requests, too many for a menu.
  const listed = choices.filter((choice, index) => index < MENU_LIMIT || choice === trace);

  const sliceName = formatDuration(bucket.width);
  const elapsed = formatElapsed(bucket.startedAt - buckets[0].startedAt, bucket.width);

  function selectBucket(index: number) {
    setBucketIndex(index);
    setChosenTraceId(null);
    setNotice(null);
  }

  function show(next: Dataset, notes: string[] = []) {
    importNumber.current++;
    setDataset(next);
    selectBucket(0);
    setShowNormal(false);
    setImportError("");
    setImportNotes(notes);
  }

  function importText(text: string, label: string) {
    try {
      const result = parseOtlp(text);
      show({ kind: "imported", label, traces: result.traces }, result.notes);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "The file could not be read.");
    }
  }

  async function importFile(file: File) {
    const thisImport = ++importNumber.current;
    const problem = checkFile(file.name, file.size);
    if (problem) return setImportError(problem);
    try {
      const text = await file.text();
      if (thisImport === importNumber.current) importText(text, `Your file: ${file.name}`);
    } catch {
      if (thisImport !== importNumber.current) return;
      setImportError(`"${file.name}" could not be opened. Check that it still exists and try again.`);
    }
  }

  // Each "Try it" step leaves a notice. Bring the panel that holds it into view.
  useEffect(() => {
    if (!notice) return;
    const panel = notice.panel === "timeline" ? timelinePanel : requestPanel;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    panel.current?.scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "start" });
  }, [notice]);

  function goToWorstSlice() {
    const worst = worstBucketIndex(buckets);
    const { summary } = buckets[worst];
    selectBucket(worst);
    const text = summary.failed
      ? `This is the worst slice: ${summary.failed} of ${summary.count} requests failed (${formatPercent(summary.failureRate)}). Over the whole run it was ${formatPercent(wholeRun.failureRate)}, so an average hides how bad this moment was.`
      : "Nothing failed in this run. This is the slice with the longest waits.";
    setNotice({ panel: "timeline", text });
  }

  function openMostTelling() {
    const slowest = mostTellingTrace(traces);
    setBucketIndex(buckets.findIndex((candidate) => candidate.traces.includes(slowest)));
    setChosenTraceId(slowest.id);
    const busiest = busiestSpanIndex(slowest);
    const text =
      `This is the slowest ${requestFailed(slowest) ? "failed " : ""}request of the run: ${formatDuration(requestDuration(slowest))}. The amber bar is where the time went: the "${slowest.spans[busiest].name}" step.` +
      (stoppedAtStep(slowest, busiest) ? " The request failed there, so the steps that come after it never ran." : "");
    setNotice({ panel: "request", text });
  }

  function compareWithNormal() {
    // Keep the visitor's own choice if it is clearly slow. Otherwise choose one.
    const slow = trace && requestDuration(trace) > 2 * requestDuration(normal) ? trace : mostTellingTrace(traces);
    setBucketIndex(buckets.findIndex((candidate) => candidate.traces.includes(slow)));
    setChosenTraceId(slow.id);
    setShowNormal(true);
    const { name, time, other } = compareBusiestStep(slow, normal);
    let text = `The "${name}" step took ${formatDuration(time)} here and ${formatDuration(other ?? 0)} in the normal request`;
    if (slow === normal) text = "There is no slower request to compare with. Both charts show the same one.";
    else if (other === null) text = `The "${name}" step took ${formatDuration(time)} here. The normal request has no step with that name.`;
    else if (other === 0) text += ".";
    else text += `: ${(time / other).toFixed(1)} times as long. Compare the other bars: do they change much?`;
    setNotice({ panel: "request", text });
  }

  const range = trace ? sharedRange(showNormal ? [trace, normal] : [trace]) : null;

  return (
    <>
      <section className="try" aria-labelledby="try-heading">
        <h2 id="try-heading">Try it</h2>
        <ol>
          <li>
            <button type="button" onClick={goToWorstSlice}>1. Jump to the worst {sliceName}</button>
            <p>Notice the red bars. That is when requests started to fail.</p>
          </li>
          <li>
            <button type="button" onClick={openMostTelling}>2. Open the slowest {wholeRun.failed > 0 && "failed "}request</button>
            <p>Notice the amber bar. One step used nearly all the time.</p>
          </li>
          <li>
            <button type="button" onClick={compareWithNormal}>3. Compare it with a normal one</button>
            <p>Notice what did not change. The steps before it changed far less.</p>
          </li>
        </ol>
      </section>

      <section className="tool" aria-labelledby="tool-heading">
        <div className="tool-head">
          <div>
            <h2 id="tool-heading">Explore the run</h2>
            <p className="quiet" role="status">
              {dataset.label}. {formatCount(traces.length)} {traces.length === 1 ? "request" : "requests"}.
            </p>
          </div>
          <div className="import">
            <button type="button" onClick={() => importText(sampleTrace, "Sample file: requests from around the moment the fault was switched on")}>Load sample trace</button>
            <button type="button" aria-describedby={importError ? "import-error" : undefined} onClick={() => fileInput.current?.click()}>
              <FolderOpen size={18} aria-hidden="true" /> Open a trace file
            </button>
            {dataset.kind === "imported" && (
              <button type="button" onClick={() => show(recordedRun)}>
                <RotateCcw size={18} aria-hidden="true" /> Back to the full run
              </button>
            )}
            <input
              ref={fileInput}
              type="file"
              hidden
              accept={FILE_TYPES.join(",")}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void importFile(file);
                event.target.value = "";
              }}
            />
          </div>
          <div role="alert" id="import-error" className="import-message">
            {importError && <p className="error"><strong>Not loaded.</strong> {importError} The data below has not changed.</p>}
          </div>
          {importNotes.length > 0 && (
            <ul className="import-message notes" role="status">
              {importNotes.map((note) => <li key={note}>{note}</li>)}
            </ul>
          )}
        </div>

        <div className="when" ref={timelinePanel}>
          <h3>When did it go wrong?</h3>
          <p className="notice" aria-live="polite">{notice?.panel === "timeline" && notice.text}</p>
          <p className="quiet">
            The run is cut into {buckets.length === 1 ? "one slice" : `${buckets.length} slices`} of {sliceName}. Click the chart, drag the slider or use the arrow buttons to choose one.
          </p>
          <Timeline buckets={buckets} selected={bucketIndex} onSelect={selectBucket} faultWindow={dataset.faultWindow} />
        </div>

        <div className="inspect">
          <div className="readout pinned">
            <h3>{sliceName} from {elapsed}</h3>
            <Readout slice={bucket.summary} wholeRun={wholeRun} />
          </div>

          <div className="request pinned" ref={requestPanel}>
            <h3>Where did the time go?</h3>
            <p className="notice" aria-live="polite">{notice?.panel === "request" && notice.text}</p>
            {trace && range ? (
              <>
                <p className="quiet">
                  A <dfn>trace</dfn> is the record of one request. Each row is a <dfn>span</dfn>: one timed step.
                </p>
                <div className="request-controls">
                  <label>
                    <span>Request</span>
                    <select value={trace.id} onChange={(event) => { setChosenTraceId(event.target.value); setNotice(null); }}>
                      {listed.map((choice, index) => (
                        <option key={choice.id} value={choice.id}>
                          {formatDuration(requestDuration(choice))}, {requestFailed(choice) ? "failed" : "answered"}
                          {index === 0 ? " (slowest here)" : ""} - {choice.id.slice(0, 8)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={showNormal} onChange={(event) => setShowNormal(event.target.checked)} />
                    Show a normal request below it
                  </label>
                </div>
                {listed.length < choices.length && (
                  <p className="quiet">The menu lists the {MENU_LIMIT} slowest of {formatCount(choices.length)} requests in this slice.</p>
                )}
                <h4>
                  Selected request: {formatDuration(requestDuration(trace))}, {requestFailed(trace) ? "failed" : "answered"}
                </h4>
                <Waterfall trace={trace} range={range} />
                {showNormal && (
                  <>
                    <h4>A normal request: {formatDuration(requestDuration(normal))}, {requestFailed(normal) ? "failed" : "answered"}</h4>
                    <Waterfall trace={normal} range={range} />
                  </>
                )}
                <WaterfallLegend />
              </>
            ) : (
              <div className="empty">
                <p>No request started in this slice, so there is nothing to draw.</p>
                <button type="button" onClick={goToWorstSlice}>Go to the worst slice instead</button>
              </div>
            )}
          </div>
        </div>
      </section>
    </>
  );
}

function Readout({ slice, wholeRun }: { slice: Summary; wholeRun: Summary }) {
  const rows: [string, string, (summary: Summary) => string][] = [
    ["Requests", "A request is one document sent to the service for processing.", (s) => formatCount(s.count)],
    ["Failed", "The service gave up and returned an error.", (s) => `${formatCount(s.failed)} (${formatPercent(s.failureRate)})`],
    ["p95 wait", "19 of every 20 requests were faster than this.", (s) => (s.p95 === null ? "none" : formatDuration(s.p95))],
    ["Burn rate", "How many times faster than allowed the error budget is being spent. The budget here is 1 failure in every 100 requests.", (s) => s.burnRate.toFixed(1) + "x"],
  ];
  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Measure</th>
          <th scope="col">Slice</th>
          <th scope="col">Whole run</th>
        </tr>
      </thead>
      {rows.map(([name, meaning, format]) => (
        <tbody key={name}>
          <tr>
            <th scope="row">{name}</th>
            <td>{format(slice)}</td>
            <td>{format(wholeRun)}</td>
          </tr>
          <tr className="meaning">
            <td colSpan={3}>{meaning}</td>
          </tr>
        </tbody>
      ))}
    </table>
  );
}
