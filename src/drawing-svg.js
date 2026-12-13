import { exportToSvg, restoreElements } from "@excalidraw/excalidraw";
import { api } from "./api.js";

export async function drawSvg({ elements, appState, files }) {
  const svg = await exportToSvg({
    elements: elements.filter((el) => !el.isDeleted),
    appState: { ...appState, exportBackground: false, exportWithDarkMode: false, exportScale: 1 },
    files: files ?? {},
  });
  return svg.outerHTML;
}

/** The picture of a stored drawing, or null if it is empty. */
export async function drawStored(content) {
  const scene = JSON.parse(content);
  const elements = restoreElements(scene.elements, null).filter((el) => !el.isDeleted);
  return elements.length ? drawSvg({ ...scene, elements }) : null;
}

const running = new Map();

/**
 * Only a browser can draw the picture, so drawings made by the AI get theirs
 * when they are first shown or downloaded. Resolves to whether there is one.
 */
export function makePreview(id) {
  if (!running.has(id))
    running.set(
      id,
      (async () => {
        const doc = await api("GET", `/documents/${id}`);
        const preview = await drawStored(doc.content);
        if (preview) await api("PUT", `/documents/${id}/preview`, { preview, version: doc.version });
        return Boolean(preview);
      })().finally(() => running.delete(id)),
    );
  return running.get(id);
}
