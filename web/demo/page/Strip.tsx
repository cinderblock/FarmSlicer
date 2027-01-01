// What says this is a demo, above the app on every page.
import { useEffect, useRef, useState } from "react";

/** The databases this site keeps: the app's, and the demo's farm. */
async function forget(): Promise<void> {
  const res = await fetch("/api/demo/reset", { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  localStorage.clear();
  // The app's own: slices and models it remembers. The worker has the farm's open.
  for (const { name } of await indexedDB.databases()) if (name && name !== "farmslicer-demo") indexedDB.deleteDatabase(name);
}

export function Strip() {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const strip = useRef<HTMLElement>(null);

  // For demo.css: what's left of the window's height.
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const seen = new ResizeObserver(() => document.documentElement.style.setProperty("--demo-strip", `${el.offsetHeight}px`));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  const startOver = async () => {
    try {
      await forget();
      location.assign("/");
    } catch (e) {
      setError(`Can't start over: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <aside className="demo-strip" ref={strip} aria-label="About this demo">
      <p>
        <strong>Demo</strong> The printers are simulated, and prints you send finish in about a minute. Everything stays in this browser.
      </p>
      <div className="demo-strip-actions">
        {error && <span className="printer-error">{error}</span>}
        {asking ? (
          <>
            <span>Undo everything you did here?</span>
            <button className="btn-sm" onClick={startOver}>
              Start over
            </button>
            <button className="btn-sm btn-ghost" onClick={() => setAsking(false)}>
              Keep it
            </button>
          </>
        ) : (
          <button className="btn-sm btn-ghost" onClick={() => setAsking(true)}>
            Start over
          </button>
        )}
        <a className="btn-sm" href="https://farmslicer.com/">
          Get FarmSlicer
        </a>
      </div>
    </aside>
  );
}

export function Trouble() {
  return (
    <main className="demo-trouble">
      <h1>The demo can’t run here</h1>
      <p>
        The demo runs its server inside your browser, as a service worker, and this browser doesn’t allow one here. Private windows often
        block them. Try a normal window, or a current Chrome, Edge, Firefox or Safari.
      </p>
      <p>
        <button onClick={() => location.reload()}>Try again</button> <a href="https://farmslicer.com/">Back to farmslicer.com</a>
      </p>
    </main>
  );
}
