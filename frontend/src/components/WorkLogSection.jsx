import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { fetchWorkLog } from "../lib/api";
import { renderMarkdown } from "../lib/formatters";

const RANGES = [
  { key: "today", label: "Today" },
  { key: "week", label: "This week" },
  { key: "custom", label: "Custom" },
];

const POLL_MS = 4000;

// Local-midnight boundaries → UTC instants. Doing this client-side is what
// makes "today" mean the user's day: the server stores timestamps in UTC and
// has no idea which day the viewer is living in.
function toLocalDayStart(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function windowFor(range, customFrom, customTo) {
  const now = new Date();
  if (range === "week") {
    // Monday-based week containing today.
    const start = toLocalDayStart(now);
    const dow = (start.getDay() + 6) % 7; // Mon=0
    start.setDate(start.getDate() - dow);
    const end = toLocalDayStart(now);
    end.setDate(end.getDate() + 1);
    return { start, end, label: "this week" };
  }
  if (range === "custom" && customFrom && customTo) {
    const start = toLocalDayStart(new Date(`${customFrom}T00:00:00`));
    const end = toLocalDayStart(new Date(`${customTo}T00:00:00`));
    end.setDate(end.getDate() + 1); // inclusive end date
    return { start, end, label: `${customFrom} — ${customTo}` };
  }
  const start = toLocalDayStart(now);
  const end = toLocalDayStart(now);
  end.setDate(end.getDate() + 1);
  return { start, end, label: "today" };
}

function isoDate(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Work log — a chronological "what did I do" check-in built from every
 * session in the project over the chosen window.
 *
 * Generation is on-demand and cached server-side per window, so switching
 * back to an already-generated range is instant and costs nothing. The
 * backend runs the summariser in a thread; this polls until it settles.
 */
export default function WorkLogSection({ projectName, visible }) {
  const [range, setRange] = useState("today");
  const today = isoDate(new Date());
  const [customFrom, setCustomFrom] = useState(today);
  const [customTo, setCustomTo] = useState(today);

  const [status, setStatus] = useState("idle"); // idle | running | complete | empty | error
  const [log, setLog] = useState("");
  const [error, setError] = useState("");
  const pollRef = useRef(null);

  const win = useMemo(
    () => windowFor(range, customFrom, customTo),
    [range, customFrom, customTo],
  );

  const load = useCallback(async (refresh = false) => {
    clearTimeout(pollRef.current);
    setError("");
    if (refresh) setLog("");
    setStatus("running");
    try {
      const r = await fetchWorkLog(projectName, {
        start: win.start.toISOString(),
        end: win.end.toISOString(),
        label: win.label,
        refresh,
      });
      if (r.status === "running") {
        pollRef.current = setTimeout(() => load(false), POLL_MS);
        return;
      }
      if (r.status === "empty") {
        setStatus("empty");
        return;
      }
      if (r.status === "error") {
        setError(r.message || "Generation failed");
        setStatus("error");
        return;
      }
      setLog(r.log || "");
      setStatus("complete");
    } catch (err) {
      setError(err.message || "Request failed");
      setStatus("error");
    }
  }, [projectName, win]);

  // Reset when the window changes — the previous window's log doesn't
  // describe the new one, and showing it while the new one generates would
  // be actively misleading.
  useEffect(() => {
    clearTimeout(pollRef.current);
    setStatus("idle");
    setLog("");
    setError("");
  }, [projectName, win.start, win.end]);

  useEffect(() => () => clearTimeout(pollRef.current), []);

  if (!visible) return null;

  const customIncomplete = range === "custom" && (!customFrom || !customTo || customFrom > customTo);

  return (
    <div className="space-y-3">
      {/* Range switcher */}
      <div className="flex items-center gap-2 flex-wrap">
        {RANGES.map((r) => (
          <button
            key={r.key}
            type="button"
            onClick={() => setRange(r.key)}
            className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
              range === r.key
                ? "bg-cyan-500 text-white"
                : "bg-elevated text-label hover:bg-hover"
            }`}
          >
            {r.label}
          </button>
        ))}
        {status === "complete" && (
          <button
            type="button"
            onClick={() => load(true)}
            title="Regenerate — discards the cached log for this window"
            className="ml-auto px-3 py-1.5 rounded-full text-sm font-medium bg-elevated text-label hover:bg-hover transition-colors"
          >
            Refresh
          </button>
        )}
      </div>

      {range === "custom" && (
        <div className="flex items-center gap-2 text-sm">
          <input
            type="date"
            value={customFrom}
            max={today}
            onChange={(e) => setCustomFrom(e.target.value)}
            className="rounded-lg bg-input px-2 py-1.5 text-body border border-divider focus:outline-none focus:ring-1 focus:ring-cyan-500"
          />
          <span className="text-dim">→</span>
          <input
            type="date"
            value={customTo}
            max={today}
            onChange={(e) => setCustomTo(e.target.value)}
            className="rounded-lg bg-input px-2 py-1.5 text-body border border-divider focus:outline-none focus:ring-1 focus:ring-cyan-500"
          />
        </div>
      )}

      {status === "idle" && (
        <div className="text-center py-10 space-y-3">
          <p className="text-sm text-faint">
            Summarise every session in this project for {win.label}.
          </p>
          <button
            type="button"
            disabled={customIncomplete}
            onClick={() => load(false)}
            className="px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 disabled:hover:bg-cyan-500 text-white text-sm font-semibold transition-colors"
          >
            Generate work log
          </button>
          {customIncomplete && (
            <p className="text-xs text-amber-400">Pick a valid date range first.</p>
          )}
        </div>
      )}

      {status === "running" && (
        <div className="text-center py-10 space-y-2">
          <div className="inline-flex items-center gap-2 text-sm text-label">
            <span className="w-2 h-2 rounded-full bg-cyan-400 motion-safe:animate-pulse" />
            Reading sessions and writing the log…
          </div>
          <p className="text-xs text-faint">Usually under a minute.</p>
        </div>
      )}

      {status === "empty" && (
        <div className="text-center py-10 text-sm text-faint">
          No session activity in this project for {win.label}.
        </div>
      )}

      {status === "error" && (
        <div className="text-center py-10 space-y-3">
          <p className="text-sm text-red-400">{error}</p>
          <button
            type="button"
            onClick={() => load(true)}
            className="px-4 py-2 rounded-xl bg-elevated hover:bg-hover text-body text-sm font-medium transition-colors"
          >
            Try again
          </button>
        </div>
      )}

      {status === "complete" && (
        <div className="rounded-2xl bg-surface p-4 shadow-card text-sm leading-relaxed break-words">
          {renderMarkdown(log, projectName)}
        </div>
      )}
    </div>
  );
}
