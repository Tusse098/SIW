import { useEffect, useMemo, useRef, useState } from "react";
import { forceCollide, forceLink, forceManyBody, forceRadial, forceSimulation } from "d3-force";
import { Minus, Plus, Scan } from "lucide-react";
import { linkTo } from "./hooks.js";
import { useWorkspace } from "./Workspace.jsx";
import { nearby } from "./web.js";

const RING = 120;
const STRETCH = 1.5;
const shorten = (title, max) => (title.length > max ? `${title.slice(0, max - 1).trimEnd()}…` : title);

// Settled once up front rather than animated: the same web always looks the same.
function layOut(documents, web, mainId) {
  const deepest = Math.max(0, ...documents.map((d) => web.depth.get(d.id) ?? 0));
  const nodes = documents.map((doc) => {
    const depth = web.depth.get(doc.id);
    return { id: doc.id, doc, depth, ring: (depth ?? deepest + 0.6) * RING };
  });
  const shown = new Set(nodes.map((n) => n.id));
  const links = web.edges.filter(([a, b]) => shown.has(a) && shown.has(b)).map(([source, target]) => ({ source, target }));
  const center = nodes.find((n) => n.id === mainId);
  if (center) Object.assign(center, { fx: 0, fy: 0 });
  forceSimulation(nodes)
    .force("link", forceLink(links).id((n) => n.id).distance(RING * 0.9).strength(0.5))
    .force("apart", forceManyBody().strength(-420))
    .force("ring", forceRadial((n) => n.ring).strength(center ? 0.35 : 0.05))
    .force("collide", forceCollide(44))
    .stop()
    .tick(300);
  // Labels are wide and so are screens.
  for (const node of nodes) node.x *= STRETCH;
  return { nodes, links };
}

function Node({ node, current, main, dim, onHover, scale, maxLabel }) {
  const { pathTo } = useWorkspace();
  const { doc, x, y, depth } = node;
  const drawing = doc.kind === "drawing";
  const r = (main ? 15 : depth === 1 ? 10 : 8) * scale ** 0.7; // small maps need relatively larger marks
  const labelSize = 13 * scale;
  return (
    <a
      {...linkTo(pathTo(doc))} transform={`translate(${x} ${y})`} draggable={false}
      className={`node ${drawing ? "drawing-node" : ""} ${main ? "main" : ""} ${current ? "here" : ""} ${depth === undefined ? "loose" : ""} ${dim ? "dim" : ""}`}
      aria-label={`${doc.title}, ${main ? "main note" : doc.kind}`} aria-current={current ? "page" : undefined}
      onPointerEnter={() => onHover(node.id)} onPointerLeave={() => onHover(null)} onFocus={() => onHover(node.id)} onBlur={() => onHover(null)}
    >
      <title>{doc.title}</title>
      <circle r={r + 12} fill="transparent" stroke="none" />
      {current && <circle className="halo" r={r + 6} />}
      {drawing ? <rect x={-r} y={-r} width={r * 2} height={r * 2} rx={4} /> : <circle r={r} />}
      <text y={r + labelSize * 1.2} fontSize={labelSize} textAnchor="middle">{shorten(doc.title, maxLabel)}</text>
    </a>
  );
}

/** `fit` is the size in pixels it will get, to keep the labels readable in a small one. */
function Web({ documents, currentId, fit, maxLabel = 26, transform }) {
  const { project, web } = useWorkspace();
  const { nodes, links } = useMemo(() => layOut(documents, web, project.main_note_id), [documents, web, project.main_note_id]);
  const [hover, setHover] = useState(null);
  const lit = hover && web.around.get(hover);
  const xs = nodes.map((n) => n.x);
  const ys = nodes.map((n) => n.y);
  const [width, height] = [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  // Space for half a label on each side, in pixels: 60 by 30.
  const scale = fit ? Math.max(width / (fit[0] - 120), height / (fit[1] - 60), 0.9) : 1;
  const pad = fit ? [60 * scale, 30 * scale] : [90, 46];
  const box = [Math.min(...xs) - pad[0], Math.min(...ys) - pad[1], width + pad[0] * 2, height + pad[1] * 2];
  return (
    <svg className="web" viewBox={box.join(" ")} role="group" aria-label="Map of linked notes">
      <g transform={transform}>
        {links.map(({ source: a, target: b }) => (
          <line key={`${a.id} ${b.id}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={hover ? (a.id === hover || b.id === hover ? "lit" : "dim") : ""} />
        ))}
        {nodes.map((n) => (
          <Node key={n.id} node={n} current={n.id === currentId} main={n.id === project.main_note_id} dim={hover && n.id !== hover && !lit?.has(n.id)} onHover={setHover} scale={scale} maxLabel={maxLabel} />
        ))}
      </g>
    </svg>
  );
}

/** Beside a note: what it links to and what links to it. */
export function LocalMap({ currentId }) {
  const { project, web } = useWorkspace();
  const documents = useMemo(() => {
    const near = nearby(web, currentId, 1);
    return project.documents.filter((d) => near.has(d.id));
  }, [project.documents, web, currentId]);
  return <Web documents={documents} currentId={currentId} fit={[272, 250]} maxLabel={17} />;
}

/** The whole project. Drag to move around, scroll to zoom. */
export default function ProjectMap({ tools }) {
  const { project, web } = useWorkspace();
  const host = useRef(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const loose = project.main_note_id && project.documents.some((d) => !web.depth.has(d.id));
  useEffect(() => {
    document.title = `Map · ${project.name}`;
  }, [project.name]);

  // Screen position to the drawing's own coordinates.
  const locate = (clientX, clientY) => {
    const svg = host.current.querySelector("svg");
    return new DOMPoint(clientX, clientY).matrixTransform(svg.getScreenCTM().inverse());
  };
  const zoom = (factor, at) =>
    setView((v) => {
      const k = Math.min(4, Math.max(0.4, v.k * factor));
      return { k, x: at.x - ((at.x - v.x) * k) / v.k, y: at.y - ((at.y - v.y) * k) / v.k };
    });
  const zoomButton = (factor) => {
    const box = host.current.getBoundingClientRect();
    zoom(factor, locate(box.x + box.width / 2, box.y + box.height / 2));
  };
  const empty = project.documents.length === 0;
  useEffect(() => {
    if (empty) return;
    const el = host.current;
    const onWheel = (event) => {
      event.preventDefault();
      zoom(Math.exp(-event.deltaY * 0.0015), locate(event.clientX, event.clientY));
    };
    el.addEventListener("wheel", onWheel, { passive: false }); // React's are passive
    return () => el.removeEventListener("wheel", onWheel);
  }, [empty]);

  const startPan = (event) => {
    if (event.button || event.target.closest("a, button")) return;
    const el = event.currentTarget;
    el.setPointerCapture(event.pointerId);
    let last = locate(event.clientX, event.clientY);
    el.onpointermove = (e) => {
      const now = locate(e.clientX, e.clientY);
      const [dx, dy] = [now.x - last.x, now.y - last.y];
      last = now;
      setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
    };
    el.onpointerup = el.onpointercancel = () => (el.onpointermove = el.onpointerup = el.onpointercancel = null);
  };

  const key = (
    <div className="mapkey">
      <span><i className="main" /> Main note</span><span><i /> Note</span><span><i className="square" /> Drawing</span>
      {loose && <span><i className="loose" /> Can't be reached from the main note</span>}
    </div>
  );

  return (
    <>
      <div className="docbar"><strong className="doctitle">Map</strong>{!empty && key}<span className="grow" />{tools}</div>
      {empty ? (
        <div className="center"><p className="muted">Nothing to show yet. Notes and drawings appear here as you add them.</p></div>
      ) : (
        <div className="map" ref={host} onPointerDown={startPan}>
          <Web documents={project.documents} transform={`translate(${view.x} ${view.y}) scale(${view.k})`} />
          <div className="mapzoom">
            <button className="icon" onClick={() => zoomButton(1.3)} aria-label="Zoom in" title="Zoom in"><Plus size={17} /></button>
            <button className="icon" onClick={() => zoomButton(1 / 1.3)} aria-label="Zoom out" title="Zoom out"><Minus size={17} /></button>
            <button className="icon" onClick={() => setView({ x: 0, y: 0, k: 1 })} aria-label="Show everything" title="Show everything"><Scan size={16} /></button>
          </div>
        </div>
      )}
    </>
  );
}
