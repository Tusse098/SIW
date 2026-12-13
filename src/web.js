// The web of linked notes: who is next to whom, and how far from the main note.

export function buildWeb({ documents, main_note_id }, links) {
  const ids = new Set(documents.map((d) => d.id));
  const out = new Map(documents.map((d) => [d.id, []]));
  const around = new Map(documents.map((d) => [d.id, new Set()]));
  const edges = links.filter(([from, to]) => ids.has(from) && ids.has(to));
  for (const [from, to] of edges) {
    out.get(from).push(to);
    around.get(from).add(to);
    around.get(to).add(from);
  }
  // Breadth first from the main note, so `parent` is the shortest way to read there.
  const depth = new Map();
  const parent = new Map();
  if (ids.has(main_note_id)) {
    depth.set(main_note_id, 0);
    for (const id of depth.keys())
      for (const next of out.get(id))
        if (!depth.has(next)) {
          depth.set(next, depth.get(id) + 1);
          parent.set(next, id);
        }
  }
  const trail = (id) => {
    const path = [];
    for (let at = parent.get(id); at !== undefined; at = parent.get(at)) path.unshift(at);
    return path;
  };
  return { edges, around, depth, trail };
}

/** The document and everything within `steps` links of it, in either direction. */
export function nearby(web, id, steps) {
  const found = new Set([id]);
  for (let i = 0; i < steps; i++) for (const at of [...found]) for (const next of web.around.get(at) ?? []) found.add(next);
  return found;
}
