import { useEffect, useMemo, useRef } from "react";
import { Excalidraw, hashElementsVersion, serializeAsJSON } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { drawSvg } from "./drawing-svg.js";
import { useTheme } from "./hooks.js";

const fingerprint = (elements, appState, files) =>
  [hashElementsVersion(elements), appState.viewBackgroundColor, Object.keys(files).length].join();

export default function DrawingEditor({ doc, read, onChange }) {
  const theme = useTheme();
  const latest = useRef(null);
  const saved = useRef(null);
  const initialData = useMemo(() => {
    const scene = JSON.parse(doc.content);
    return { elements: scene.elements, appState: scene.appState, files: scene.files, scrollToContent: true };
  }, [doc]);

  useEffect(() => {
    read.current = async () => {
      const { elements, appState, files } = latest.current;
      const content = serializeAsJSON(elements, appState, files, "local");
      let preview;
      try {
        preview = await drawSvg({ elements, appState, files });
      } catch (err) {
        console.error("Couldn't draw the preview", err); // the drawing itself still saves
      }
      return { content, preview };
    };
  }, [read]);

  return (
    <div className="drawing">
      <Excalidraw
        initialData={initialData}
        theme={theme}
        autoFocus
        excalidrawAPI={(excalidraw) => {
          // Zoom out if needed, so a big drawing opens whole. Runs after it has loaded.
          const stop = excalidraw.onChange((_elements, appState) => {
            if (appState.isLoading) return;
            stop();
            excalidraw.scrollToContent(undefined, {
              fitToContent: true,
              canvasOffsets: { top: 80, bottom: 70, left: 30, right: 30 }, // clear of the toolbars
            });
          });
        }}
        name={doc.title}
        onChange={(elements, appState, files) => {
          // Fires on every pointer move; only real edits should save.
          const now = fingerprint(elements, appState, files);
          latest.current = { elements, appState, files };
          if (appState.isLoading) return;
          if (saved.current === null) saved.current = now;
          if (saved.current === now) return;
          saved.current = now;
          onChange();
        }}
        UIOptions={{ canvasActions: { toggleTheme: false } }}
      />
    </div>
  );
}
