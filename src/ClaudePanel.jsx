import { useEffect, useRef, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { useTheme } from "./hooks.js";

const THEMES = {
  light: { background: "#fbfcfc", foreground: "#1b2328", cursor: "#1b2328", cursorAccent: "#fbfcfc", selectionBackground: "#ffe06699" },
  dark: { background: "#171b1e", foreground: "#e6ebed", cursor: "#e6ebed", cursorAccent: "#171b1e", selectionBackground: "#6b5a1a" },
};

export default function ClaudePanel({ room, title, onClose }) {
  const host = useRef(null);
  const term = useRef(null);
  const socket = useRef(null);
  const [state, setState] = useState("connecting");
  const [attempt, setAttempt] = useState(0);
  const theme = useTheme();
  const themeRef = useRef(theme);
  themeRef.current = theme;

  useEffect(() => {
    if (term.current) term.current.options.theme = THEMES[theme];
  }, [theme]);

  useEffect(() => {
    const t = new Terminal({
      fontFamily: '"JetBrains Mono Variable", monospace',
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: true,
      minimumContrastRatio: 4.5,
      scrollback: 5000,
      theme: THEMES[themeRef.current],
    });
    const fit = new FitAddon();
    t.loadAddon(fit);
    term.current = t;
    let ws, observer;
    let cancelled = false;
    setState("connecting");

    // Measure only once the font is in, or the grid comes out the wrong size.
    document.fonts.load('13px "JetBrains Mono Variable"').catch(() => {}).then(() => {
      if (cancelled) return;
      t.open(host.current);
      fit.fit();
      const url = new URL(`/ws/terminal?room=${room}&cols=${t.cols}&rows=${t.rows}`, location.href);
      url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      ws = socket.current = new WebSocket(url);
      const send = (message) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(message));
      let exited = false;
      ws.onopen = () => {
        setState("open");
        send({ type: "resize", cols: t.cols, rows: t.rows });
        t.focus();
      };
      ws.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.type === "data") t.write(message.data);
        if (message.type === "exit") {
          exited = true;
          setState("stopped");
        }
      };
      ws.onclose = () => !cancelled && !exited && setState("lost");
      t.onData((data) => send({ type: "input", data }));
      t.onResize(({ cols, rows }) => send({ type: "resize", cols, rows }));
      observer = new ResizeObserver(() => fit.fit());
      observer.observe(host.current);
    });

    return () => {
      cancelled = true;
      observer?.disconnect();
      ws?.close();
      t.dispose();
      term.current = null;
    };
  }, [room, attempt]);

  const restart = () => {
    if (state === "open") socket.current.send(JSON.stringify({ type: "stop" }));
    else setAttempt((n) => n + 1);
  };

  return (
    <>
      <div className="claudebar">
        <h2>{title}</h2>
        <span className="grow" />
        {state === "open" && <button className="icon" onClick={restart} aria-label="End conversation" title="End conversation"><RotateCcw size={16} /></button>}
        <button className="icon" onClick={onClose} aria-label={`Close ${title}`} title="Close (the conversation keeps running)"><X size={17} /></button>
      </div>
      {(state === "stopped" || state === "lost") && (
        <div className="banner">
          <span>{state === "stopped" ? "The conversation has ended." : "Lost the connection to Claude."}</span>
          <button className="button" onClick={restart}>{state === "stopped" ? "Start a new one" : "Reconnect"}</button>
        </div>
      )}
      <div className="console"><div ref={host} /></div>
    </>
  );
}
