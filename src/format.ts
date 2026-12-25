// Turn raw numbers into the units a person would use.

export const formatCount = (value: number) => value.toLocaleString("en-GB");

export const formatPercent = (share: number) => (share * 100).toFixed(1) + "%";

/** 0.4 ms, 132 ms, 1.05 s, 2 min 5 s */
export function formatDuration(ms: number): string {
  if (ms === 0) return "0 ms";
  if (ms < 10) return Number(ms.toPrecision(2)) + " ms";
  if (ms < 999.5) return Math.round(ms) + " ms";
  if (ms < 59_950) return Number((ms / 1000).toFixed(ms < 9_995 ? 2 : 1)) + " s";
  const seconds = Math.round(ms / 1000);
  const rest = seconds % 60;
  return Math.floor(seconds / 60) + " min" + (rest ? " " + rest + " s" : "");
}

/** Time since the run began, as minutes:seconds. Short captures also need the milliseconds. */
export function formatElapsed(ms: number, bucketWidth: number): string {
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  const clock = minutes + ":" + String(seconds).padStart(2, "0");
  return bucketWidth < 1000 ? clock + "." + String(Math.floor(ms % 1000)).padStart(3, "0") : clock;
}

/** Axis marks for things that are counted. Half a request does not exist. */
export const countMarks = (end: number, wanted?: number) => axisMarks(end, wanted).filter(Number.isInteger);

/** Round axis marks (0, 200, 400...) that cover the range from 0 to `end`. */
export function axisMarks(end: number, wanted = 5): number[] {
  if (!(end > 0)) return [0];
  const rough = end / wanted;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((factor) => factor * power).find((size) => size >= rough)!;
  return Array.from({ length: Math.floor(end / step + 1e-9) + 1 }, (_, i) =>
    Number((i * step).toPrecision(12)),
  );
}
