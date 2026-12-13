// Turns an Excalidraw scene into plain text, for search and for AI clients
// that can't see the picture: every label, then which shapes arrows connect.
export function describeScene(json) {
  let elements;
  try {
    elements = JSON.parse(json).elements;
  } catch {
    return "";
  }
  if (!Array.isArray(elements)) return "";
  const live = elements.filter((el) => el && !el.isDeleted);
  const labels = new Map();
  for (const el of live) {
    if (el.type !== "text" || typeof el.text !== "string") continue;
    const text = (el.originalText ?? el.text).replace(/\s+/g, " ").trim();
    if (text) labels.set(el.containerId ?? el.id, text);
  }
  const arrows = live
    .filter((el) => el.type === "arrow" && el.startBinding && el.endBinding)
    .map((el) => {
      const from = labels.get(el.startBinding.elementId) ?? "(unlabelled)";
      const to = labels.get(el.endBinding.elementId) ?? "(unlabelled)";
      const via = labels.get(el.id);
      return `${from} -> ${to}${via ? ` (${via})` : ""}`;
    });
  return [...labels.values(), ...(arrows.length ? ["", "Connections:", ...arrows] : [])].join("\n");
}
