import { lazy, Suspense, useEffect, useState } from "react";
import { PanelRight } from "lucide-react";

const ClaudePanel = lazy(() => import("./ClaudePanel.jsx"));
const clampWidth = (w) => Math.min(Math.max(w, 340), Math.max(340, innerWidth - 560));

/** Whether a Claude window is open, remembered under `key`. */
export function useClaude(key) {
  const [open, setOpen] = useState(() => localStorage.getItem(key) === "open" && innerWidth > 1100);
  useEffect(() => localStorage.setItem(key, open ? "open" : "closed"), [key, open]);
  return [open, setOpen];
}

export const ClaudeToggle = ({ open, setOpen }) => (
  <button className={`button claude-toggle ${open ? "on" : ""}`} onClick={() => setOpen(!open)} aria-pressed={open}>
    <PanelRight size={16} aria-hidden /> Claude
  </button>
);

/** The resizable column on the right. `room` is a project id or "brainstorm". */
export default function ClaudeSide({ room, title = "Claude", onClose }) {
  const [width, setWidth] = useState(() => clampWidth(Number(localStorage.getItem("claudeWidth")) || 480));
  const resize = (value) => {
    const next = clampWidth(value);
    setWidth(next);
    localStorage.setItem("claudeWidth", next);
  };
  const startResize = (event) => {
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    handle.onpointermove = (e) => resize(innerWidth - e.clientX);
    handle.onpointerup = handle.onpointercancel = () => (handle.onpointermove = handle.onpointerup = handle.onpointercancel = null);
  };
  const nudge = (event) => {
    const step = { ArrowLeft: 24, ArrowRight: -24 }[event.key];
    if (step) resize(width + step);
  };
  return (
    <aside className="claude" aria-label={title} style={{ "--claude-width": `${width}px` }}>
      <div className="resizer" role="separator" aria-orientation="vertical" aria-label={`Resize ${title}`} tabIndex={0} onPointerDown={startResize} onKeyDown={nudge} />
      <Suspense fallback={null}>
        <ClaudePanel room={room} title={title} onClose={onClose} />
      </Suspense>
    </aside>
  );
}
