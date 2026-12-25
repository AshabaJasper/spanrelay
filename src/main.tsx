import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { recordedRun } from "./dataset";
import { Explorer } from "./explorer";
import { formatCount, formatDuration } from "./format";
import { Race } from "./race";
import { mostTellingTrace, rankStepsByGrowth, summarize, typicalTrace } from "./telemetry";
import { Masthead, REPO, SideSection } from "./ui";
import "./page.css";

const { traces } = recordedRun;
const wholeRun = summarize(traces);
const [culprit] = rankStepsByGrowth(traces);

const terms: [string, string][] = [
  ["Request", "One job sent to a service. Here, one document to process."],
  ["Span", "One timed step of a request: a name, a start, an end, and the step that called it."],
  ["Trace", "All the spans of one request, joined together."],
  ["Self time", "How long a step was busy itself, not waiting for the steps it called."],
  ["Timeout", "A limit on waiting. When a step passes the limit, the service stops it and returns an error."],
  ["p95", "Sort all the waits from short to long. 19 of every 20 requests were faster than this one."],
  ["Error budget", "The failures a service allows itself. A promise of 99% success leaves a budget of 1 failure in 100."],
  ["Burn rate", "How many times faster than allowed the budget is being spent. At 1x it lasts exactly as long as planned."],
];

const pipeline: [string, string][] = [
  ["Load script", "Sends documents, and turns the fault on and off"],
  ["Python service", "Handles each document in named steps"],
  ["OpenTelemetry", "Times every step and records which step called it"],
  ["Trace file", "Every step of every request, as OTLP JSON"],
  ["This page", "Finds the slow step and draws it"],
];

function Page() {
  return (
    <>
      <a className="skip" href="#main">Skip to the content</a>
      <Masthead />
      <main id="main" className="page">
        <section className="answer" aria-labelledby="question">
          <h1 id="question">Which step made the service slow?</h1>
          <p className="lead">
            <strong>The "{culprit.name}" step.</strong> In ordinary requests it took {formatDuration(culprit.normal)}. In the slowest 5% it took {formatDuration(culprit.slow)}. The step has a limit of 1 second, and {formatCount(wholeRun.failed)} of {formatCount(wholeRun.count)} requests failed because they passed it. The timings are real recordings from a small test service that was broken on purpose.
          </p>
          <Race normal={typicalTrace(traces)} failed={mostTellingTrace(traces)} />
        </section>

        <section className="facts" aria-labelledby="facts-heading">
          <h2 id="facts-heading">What you are looking at</h2>
          <dl>
            <div><dt>The timings are recorded, the fault is staged</dt><dd>A small Python service ran on a laptop for eight minutes. A script sent it invented documents and made one step slow for two of those minutes.</dd></div>
            <div><dt>The logic finds the slow step</dt><dd>It compares the slowest 5% of requests with the faster half, and picks the step whose own time grew the most. It is not told when the fault was on.</dd></div>
            <div><dt>Three things are measured</dt><dd>How long each step took, how many requests failed, and how fast those failures use up what the service allows itself.</dd></div>
          </dl>
        </section>

        <Explorer />

        <SideSection id="terms" title="Terms">
          <dl className="terms">
            {terms.map(([term, meaning]) => <div key={term}><dt>{term}</dt><dd>{meaning}</dd></div>)}
          </dl>
        </SideSection>

        <SideSection id="how" title="How it works">
          <ol className="pipeline">
            {pipeline.map(([name, job]) => <li key={name}><strong>{name}</strong><span>{job}</span></li>)}
          </ol>
          <p>The service receives a document, extracts its text, classifies it and stores the result. Each step does a little real work, then waits. The wait stands in for a disk, a network or a text-recognition engine.</p>
          <p>OpenTelemetry is an open standard for timing software. Here it times each step and notes which step called it. That gives one tree of steps for every request.</p>
          <p>To find the slow step, the page works out each step's self time: the time it was busy itself, not waiting for others. Then it compares slow requests with ordinary ones. <a href={REPO + "/blob/main/docs/how-it-works.md"}>Read the full walkthrough</a>.</p>
        </SideSection>

        <SideSection id="limits" title="Limits">
          <ul className="limits">
            <li>The service is a test bench, not a product. It has no real users, and its documents are invented.</li>
            <li>The fault was put there on purpose, so this shows that the method can find a known cause. Real incidents often have several causes at once.</li>
            <li>The steps spend most of their time in planned waits. The other steps stayed steady because nothing in this service makes them compete for the same resource.</li>
            <li>Everything ran in one process on one laptop. These traces do not cross from one server to another.</li>
            <li>The method finds where the time went. It does not explain why that step became slow.</li>
            <li>The page reads finished recordings. It does not watch a live service or send alerts.</li>
          </ul>
        </SideSection>
      </main>
      <footer className="page">
        <p>Code under the <a href={REPO + "/blob/main/LICENSE"}>MIT licence</a>. The recording is part of this project and uses the same licence.</p>
        <p><a href={REPO}>spanrelay on GitHub</a></p>
      </footer>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><Page /></StrictMode>);
