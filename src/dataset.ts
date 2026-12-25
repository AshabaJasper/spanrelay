import { unpackRun } from "./recording.ts";
import run from "./run.json";
import type { Trace } from "./telemetry.ts";

/** A set of traces the tool can show, with what the visitor should know about it. */
export interface Dataset {
  kind: "recorded" | "imported";
  label: string;
  traces: Trace[];
  /** Width of one slice of the timeline in milliseconds. Left out for imported files. */
  bucketWidth?: number;
  /** When the fault was switched on and off, in milliseconds since 1970. */
  faultWindow?: [number, number];
}

export const recordedRun: Dataset = {
  kind: "recorded",
  label: "Recorded run: a small Python service on a laptop, broken on purpose for two minutes",
  traces: unpackRun({ ...run, faultWindow: [run.faultWindow[0], run.faultWindow[1]] }),
  bucketWidth: 10_000,
  faultWindow: [run.faultWindow[0], run.faultWindow[1]],
};
