import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

export const REPO = "https://github.com/AshabaJasper/spanrelay";
const PORTFOLIO = "https://ashabajasper.github.io/AshabaJasper/";

export function Masthead() {
  return (
    <header className="masthead">
      <div className="page masthead-row">
        <a className="brand" href="#top">
          <svg viewBox="0 0 24 20" width="24" height="20" aria-hidden="true">
            <rect x="0" y="1" width="8" height="4" rx="1" />
            <rect x="4" y="8" width="18" height="4" rx="1" className="brand-hot" />
            <rect x="18" y="15" width="4" height="4" rx="1" />
          </svg>
          spanrelay
        </a>
        <nav aria-label="Project links">
          <a href={PORTFOLIO}>
            <span className="wide-only">Ashaba Jasper - ML and data portfolio</span>
            <span className="phone-only">Portfolio</span>
          </a>
          <a href={REPO}>Code</a>
        </nav>
      </div>
    </header>
  );
}

/** A page section with its heading in a side column on wide screens. */
export function SideSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="side-section" aria-labelledby={id}>
      <h2 id={id} className="pinned">{title}</h2>
      <div>{children}</div>
    </section>
  );
}

/** Width of an element in pixels, kept up to date when the layout changes. */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.clientWidth);
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}
