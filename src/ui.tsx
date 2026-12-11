import { Github, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import "./style.css";

export const fmt = (x: number) =>
  x.toLocaleString("en-US", { maximumFractionDigits: 0 });
export const pct = (x: number) =>
  Number.isFinite(x) ? (x * 100).toFixed(1) + "%" : "—";
export function Stats({ values }: { values: [string, ReactNode][] }) {
  return (
    <div className="stats">
      {values.map(([k, v]) => (
        <div key={k} className="stat">
          <span>{k}</span>
          <b>{v}</b>
        </div>
      ))}
    </div>
  );
}
export function Frame({
  children,
  source,
  icon,
}: {
  children: ReactNode;
  source: ReactNode;
  icon: ReactNode;
}) {
  return (
    <main>
      <header>
        <div className="brand">{icon}SpanRelay</div>
        <a
          href="https://github.com/AshabaJasper/spanrelay"
          target="_blank"
          rel="noreferrer"
        >
          <Github size={19} />
          GitHub <ArrowUpRight size={15} />
        </a>
      </header>
      {children}
      <footer>
        {source}
        <a href="https://ashabajasper.dev">
          Ashaba Joshua Jasper <ArrowUpRight size={15} />
        </a>
      </footer>
    </main>
  );
}
