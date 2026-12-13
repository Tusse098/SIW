// Lets an AI make and change Excalidraw drawings by describing shapes and
// arrows. Pure functions on the scene; nothing here touches the database.
import { randomInt, randomUUID } from "node:crypto";
import dagre from "@dagrejs/dagre";
import { badRequest } from "./errors.js";

// name: [stroke, fill], from Excalidraw's own palette
const PALETTE = {
  black: ["#1e1e1e", "transparent"],
  gray: ["#495057", "#e9ecef"],
  red: ["#e03131", "#ffc9c9"],
  orange: ["#e8590c", "#ffd8a8"],
  yellow: ["#f08c00", "#ffec99"],
  green: ["#2f9e44", "#b2f2bb"],
  blue: ["#1971c2", "#a5d8ff"],
  purple: ["#6741d9", "#d0bfff"],
};
export const COLORS = Object.keys(PALETTE);
export const SHAPES = ["rectangle", "ellipse", "diamond", "text"];
const BOXES = SHAPES.slice(0, 3);

const FONT_SIZE = 20;
const LINE_HEIGHT = 1.25;
const MAX_LABEL_WIDTH = 220;
const PADDING = 20;
const ARROW_GAP = 6;
// How much of a shape's width and height its label can use.
const ROOM = { rectangle: 1, text: 1, ellipse: Math.SQRT1_2, diamond: 0.5 };

// ---------- elements ----------

const touch = (el) =>
  Object.assign(el, { version: (el.version ?? 0) + 1, versionNonce: randomInt(2 ** 31), updated: Date.now() });

const element = (type, props) =>
  touch({
    id: randomUUID(), type, x: 0, y: 0, width: 0, height: 0, angle: 0,
    strokeColor: PALETTE.black[0], backgroundColor: "transparent", fillStyle: "solid",
    strokeWidth: 2, strokeStyle: "solid", roughness: 1, opacity: 100, groupIds: [], frameId: null,
    roundness: null, seed: randomInt(2 ** 31), isDeleted: false, boundElements: [], link: null, locked: false,
    ...props,
  });

const colors = (color, type) => {
  const [strokeColor, backgroundColor] = PALETTE[color];
  return BOXES.includes(type) ? { strokeColor, backgroundColor } : { strokeColor };
};

// ---------- text ----------

// Widths of the characters from space to ~ in Excalifont, in hundredths of the font size.
const WIDTHS = [
  40, 31, 37, 78, 72, 93, 72, 22, 44, 40, 52, 55, 26, 41, 27, 56, 67, 43, 70, 61, 59, 62, 65, 55, 64, 63, 27, 29, 55, 55, 55, 46,
  83, 68, 76, 63, 78, 70, 66, 78, 57, 55, 57, 61, 54, 77, 64, 77, 70, 77, 73, 62, 85, 74, 59, 79, 63, 57, 83, 47, 59, 49, 51, 67,
  60, 58, 56, 50, 61, 54, 50, 55, 56, 25, 33, 54, 22, 66, 53, 60, 54, 55, 42, 55, 56, 55, 53, 68, 59, 53, 57, 51, 30, 54, 67,
];

function textWidth(text, fontSize) {
  let width = 0;
  // Accented letters are as wide as their base letter. Anything else is a guess on the wide side.
  for (const char of text.normalize("NFD").replace(/\p{M}/gu, "")) width += WIDTHS[char.codePointAt(0) - 32] ?? 110;
  return (width / 100) * fontSize;
}

function wrap(text, fontSize, maxWidth) {
  const fits = (line) => textWidth(line, fontSize) <= maxWidth;
  const lines = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (let word of paragraph.split(" ")) {
      const joined = line ? `${line} ${word}` : word;
      if (fits(joined)) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      for (; !fits(word); ) {
        const chars = [...word];
        let n = chars.length;
        while (n > 1 && !fits(chars.slice(0, n).join(""))) n--;
        if (n === chars.length) break; // a single character wider than the box
        lines.push(chars.slice(0, n).join(""));
        word = chars.slice(n).join("");
      }
      line = word;
    }
    lines.push(line);
  }
  return {
    text: lines.join("\n"),
    width: Math.ceil(Math.max(...lines.map((l) => textWidth(l, fontSize)))),
    height: lines.length * fontSize * LINE_HEIGHT,
  };
}

const textElement = (props) =>
  element("text", {
    fontSize: FONT_SIZE, fontFamily: 5, lineHeight: LINE_HEIGHT, textAlign: "left", verticalAlign: "top",
    containerId: null, autoResize: true, ...props,
  });

const cleanLabel = (label) => String(label ?? "").replace(/\r\n?/g, "\n").replace(/\t/g, " ").trim();

// ---------- a scene being edited ----------

const centre = (el) => [el.x + el.width / 2, el.y + el.height / 2];

class Diagram {
  constructor(scene) {
    this.elements = scene.elements;
    this.byId = new Map(this.elements.filter((el) => !el.isDeleted).map((el) => [el.id, el]));
    this.moved = new Set(); // shapes whose arrows need a new route
  }

  get live() {
    return [...this.byId.values()];
  }

  find(id) {
    const el = this.byId.get(id);
    if (!el) throw badRequest(`There is nothing with the id "${id}" in this drawing`);
    return el;
  }

  add(el) {
    this.elements.push(el);
    this.byId.set(el.id, el);
    return el;
  }

  claimId(id) {
    if (id !== undefined && this.elements.some((el) => el.id === id))
      throw badRequest(`The id "${id}" is used more than once`);
    return id ?? randomUUID();
  }

  bind(host, el) {
    host.boundElements = [...(host.boundElements ?? []).filter((b) => b.id !== el.id), { id: el.id, type: el.type }];
    touch(host);
  }

  labelOf(el) {
    return this.live.find((t) => t.type === "text" && t.containerId === el.id);
  }

  arrowsAt(el) {
    return this.live.filter(
      (a) => a.type === "arrow" && (a.startBinding?.elementId === el.id || a.endBinding?.elementId === el.id),
    );
  }

  remove(id) {
    const el = this.byId.get(id);
    if (!el) return;
    this.byId.delete(id);
    this.elements.splice(this.elements.indexOf(el), 1);
    for (const other of this.live) {
      if (other.boundElements?.some((b) => b.id === id)) {
        other.boundElements = other.boundElements.filter((b) => b.id !== id);
        touch(other);
      }
      if (other.frameId === id) touch(Object.assign(other, { frameId: null }));
    }
    const label = this.labelOf(el);
    if (label) this.remove(label.id);
    for (const arrow of this.arrowsAt(el)) this.remove(arrow.id);
  }

  /** Sets a label, growing the shape if it no longer fits, and centres it. */
  fitLabel(el, value) {
    let label = this.labelOf(el);
    if (value !== undefined) {
      const text = cleanLabel(value);
      if (!text) {
        if (label) this.remove(label.id);
        return;
      }
      if (!label) {
        label = this.add(
          textElement({ containerId: el.id, textAlign: "center", verticalAlign: "middle", strokeColor: PALETTE.black[0], groupIds: el.groupIds ?? [], frameId: el.frameId ?? null }),
        );
        this.bind(el, label);
      }
      label.originalText = text;
    }
    if (!label) return;
    const source = label.originalText ?? label.text;
    if (el.type === "arrow") {
      Object.assign(label, wrap(source, label.fontSize, MAX_LABEL_WIDTH));
      this.centreOnArrow(el, label);
    } else {
      const room = ROOM[el.type] ?? 1;
      const wrapped = wrap(source, label.fontSize, Math.max(el.width * room - 10, label.fontSize * 2));
      const needed = { width: (wrapped.width + 10) / room, height: (wrapped.height + 10) / room };
      if (needed.width > el.width || needed.height > el.height) {
        el.width = Math.round(Math.max(el.width, needed.width));
        el.height = Math.round(Math.max(el.height, needed.height));
        this.moved.add(el);
      }
      const [cx, cy] = centre(el);
      Object.assign(label, wrapped, { x: cx - wrapped.width / 2, y: cy - wrapped.height / 2 });
    }
    touch(label);
  }

  centreOnArrow(arrow, label) {
    const { points } = arrow;
    const n = points.length;
    const a = points[Math.floor((n - 1) / 2)];
    const b = points[Math.ceil((n - 1) / 2)];
    label.x = arrow.x + (a[0] + b[0]) / 2 - label.width / 2;
    label.y = arrow.y + (a[1] + b[1]) / 2 - label.height / 2;
  }

  // ---------- adding ----------

  addShape({ id, type, label, color = "black", x, y, width, height }) {
    const text = cleanLabel(label);
    const at = { id: this.claimId(id), x: x ?? 0, y: y ?? 0, ...colors(color, type) };
    if (type === "text") {
      if (!text) throw badRequest("A text shape needs a label");
      return this.add(textElement({ ...at, ...wrap(text, FONT_SIZE, width ?? 420), originalText: text }));
    }
    const room = ROOM[type];
    const size = wrap(text, FONT_SIZE, width ? Math.max(width * room - 10, FONT_SIZE * 2) : MAX_LABEL_WIDTH);
    const el = this.add(
      element(type, {
        ...at,
        width: width ?? Math.max(120, Math.round(size.width / room + PADDING * 2)),
        height: height ?? Math.max(64, Math.round(size.height / room + PADDING * 2)),
        roundness: type === "ellipse" ? null : { type: type === "diamond" ? 2 : 3 },
      }),
    );
    if (text) this.fitLabel(el, text);
    return el;
  }

  addArrow({ id, from, to, label, color = "black", dashed = false }) {
    const ends = [from, to].map((end) => {
      const el = this.find(end);
      if (!SHAPES.includes(el.type) && el.type !== "image") throw badRequest(`An arrow can't connect to "${end}"`);
      if (el.containerId) throw badRequest(`"${end}" is a label; connect to its shape instead`);
      return el;
    });
    const arrow = this.add(
      element("arrow", {
        id: this.claimId(id), ...colors(color, "arrow"), strokeStyle: dashed ? "dashed" : "solid",
        points: [[0, 0], [0, 0]], lastCommittedPoint: null, startArrowhead: null, endArrowhead: "arrow", elbowed: false,
        startBinding: { elementId: from, focus: 0, gap: ARROW_GAP },
        endBinding: { elementId: to, focus: 0, gap: ARROW_GAP },
        roundness: { type: 2 },
      }),
    );
    for (const el of new Set(ends)) this.bind(el, arrow);
    if (cleanLabel(label)) this.fitLabel(arrow, label);
    return arrow;
  }

  // ---------- arrow routes ----------

  setRoute(arrow, points) {
    const [[x, y]] = points;
    const relative = points.map(([px, py]) => [px - x, py - y]);
    const span = (axis) => Math.max(...relative.map((p) => p[axis])) - Math.min(...relative.map((p) => p[axis]));
    Object.assign(arrow, { x, y, points: relative, width: span(0), height: span(1) });
    touch(arrow);
    const label = this.labelOf(arrow);
    if (label) touch(label) && this.centreOnArrow(arrow, label);
  }

  /** `bends` are the points between the two ends, if the arrow isn't straight. */
  route(arrow, bends = []) {
    const from = this.byId.get(arrow.startBinding?.elementId);
    const to = this.byId.get(arrow.endBinding?.elementId);
    if (arrow.elbowed) Object.assign(arrow, { elbowed: false, fixedSegments: null, startIsSpecial: null, endIsSpecial: null });
    for (const side of ["startBinding", "endBinding"])
      if (arrow[side]?.fixedPoint) arrow[side] = { elementId: arrow[side].elementId, focus: 0, gap: ARROW_GAP };

    if (from && from === to) {
      const right = from.x + from.width + ARROW_GAP;
      const top = from.y - ARROW_GAP;
      const [cx, cy] = centre(from);
      return this.setRoute(arrow, [[right, cy], [right + 40, cy], [right + 40, top - 40], [cx, top - 40], [cx, top]]);
    }
    const last = arrow.points.at(-1);
    let start = from ? centre(from) : [arrow.x, arrow.y];
    let end = to ? centre(to) : [arrow.x + last[0], arrow.y + last[1]];
    if (!bends.length && from && to) {
      // Arrows between the same two shapes run side by side.
      const twins = this.arrowsAt(from).filter((a) => a.startBinding?.elementId === to.id || a.endBinding?.elementId === to.id);
      const length = Math.hypot(end[0] - start[0], end[1] - start[1]) || 1;
      const flip = from.id < to.id ? 1 : -1; // same side whichever way the arrow points
      const shift = (twins.indexOf(arrow) - (twins.length - 1) / 2) * 28 * flip;
      const side = [(-(end[1] - start[1]) / length) * shift, ((end[0] - start[0]) / length) * shift];
      start = [start[0] + side[0], start[1] + side[1]];
      end = [end[0] + side[0], end[1] + side[1]];
    }
    const first = from ? edgePoint(from, start, bends[0] ?? end) : start;
    const final = to ? edgePoint(to, end, bends.at(-1) ?? start) : end;
    this.setRoute(arrow, [first, ...bends, final]);
  }

  crossesAShape(arrow) {
    const ends = [arrow.startBinding.elementId, arrow.endBinding.elementId];
    const [dx, dy] = arrow.points.at(-1);
    const others = this.live.filter((el) => SHAPES.includes(el.type) && !el.containerId && !ends.includes(el.id));
    return others.some((el) => {
      for (let i = 0; i <= 40; i++) {
        const px = arrow.x + (dx * i) / 40;
        const py = arrow.y + (dy * i) / 40;
        if (px > el.x - 8 && px < el.x + el.width + 8 && py > el.y - 8 && py < el.y + el.height + 8) return true;
      }
      return false;
    });
  }
}

function isInside(el, x, y) {
  const [cx, cy] = centre(el);
  const dx = Math.abs(x - cx) / (el.width / 2 || 1);
  const dy = Math.abs(y - cy) / (el.height / 2 || 1);
  if (el.type === "ellipse") return dx * dx + dy * dy <= 1;
  if (el.type === "diamond") return dx + dy <= 1;
  return dx <= 1 && dy <= 1;
}

/** Where the line from `inside` to `outside` leaves the shape, plus a small gap. */
function edgePoint(el, inside, outside) {
  const dx = outside[0] - inside[0];
  const dy = outside[1] - inside[1];
  let low = 0;
  let high = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (low + high) / 2;
    if (isInside(el, inside[0] + dx * mid, inside[1] + dy * mid)) low = mid;
    else high = mid;
  }
  const t = Math.min(low + ARROW_GAP / (Math.hypot(dx, dy) || 1), 1);
  return [inside[0] + dx * t, inside[1] + dy * t];
}

// ---------- layout ----------

/** Places new shapes below `top`, and returns the bends of the arrows between them. */
function layOut(diagram, shapes, arrows, direction, left, top) {
  const graph = new dagre.graphlib.Graph({ multigraph: true });
  graph.setGraph({ rankdir: direction === "right" ? "LR" : "TB", nodesep: 50, ranksep: 70, edgesep: 30 });
  graph.setDefaultEdgeLabel(() => ({}));
  for (const el of shapes) graph.setNode(el.id, { width: el.width, height: el.height });
  const inside = arrows.filter((a) => {
    const [from, to] = [a.startBinding.elementId, a.endBinding.elementId];
    return from !== to && graph.hasNode(from) && graph.hasNode(to);
  });
  for (const arrow of inside) {
    const label = diagram.labelOf(arrow);
    const size = label ? { width: label.width + 16, height: label.height + 16, labelpos: "c" } : {};
    graph.setEdge(arrow.startBinding.elementId, arrow.endBinding.elementId, size, arrow.id);
  }
  dagre.layout(graph);
  const nodes = shapes.map((el) => graph.node(el.id));
  const dx = left - Math.min(...nodes.map((n) => n.x - n.width / 2));
  const dy = top - Math.min(...nodes.map((n) => n.y - n.height / 2));
  shapes.forEach((el, i) => {
    el.x = Math.round(nodes[i].x - el.width / 2 + dx);
    el.y = Math.round(nodes[i].y - el.height / 2 + dy);
    diagram.fitLabel(el);
  });
  const bends = new Map();
  for (const arrow of inside) {
    const { points } = graph.edge(arrow.startBinding.elementId, arrow.endBinding.elementId, arrow.id);
    bends.set(arrow, points.slice(1, -1).map((p) => [p.x + dx, p.y + dy]));
  }
  return bends;
}

// ---------- what the MCP tools use ----------

/**
 * Applies { remove, update, shapes, arrows, direction } to a scene and returns
 * a new one. Anything that isn't named stays exactly as it was.
 */
export function editScene(scene, { remove = [], update = [], shapes = [], arrows = [], direction = "down" }) {
  const next = structuredClone(scene);
  const diagram = new Diagram(next);

  for (const id of remove) diagram.find(id);
  for (const id of remove) diagram.remove(id);

  for (const { id, label, color, x, y, width, height } of update) {
    const el = diagram.find(id);
    const isShape = SHAPES.includes(el.type);
    const moves = [x, y, width, height].some((v) => v !== undefined);
    if (el.containerId) throw badRequest(`"${id}" is a label; change the shape it belongs to instead`);
    if (moves && ["arrow", "frame", "magicframe"].includes(el.type))
      throw badRequest(`"${id}" can't be moved directly${el.type === "arrow" ? "; move the shapes it connects" : ""}`);
    if ((width ?? height) !== undefined && !BOXES.includes(el.type)) throw badRequest(`"${id}" can't be resized`);
    if (label !== undefined && !isShape && el.type !== "arrow") throw badRequest(`"${id}" can't have a label`);
    if (color !== undefined) Object.assign(el, colors(color, el.type));
    if (moves) {
      Object.assign(el, { x: x ?? el.x, y: y ?? el.y, width: width ?? el.width, height: height ?? el.height });
      diagram.moved.add(el);
    }
    if (el.type === "text" && label !== undefined) {
      const text = cleanLabel(label);
      if (!text) throw badRequest(`"${id}" is a text; remove it instead of emptying it`);
      Object.assign(el, wrap(text, el.fontSize, Math.max(420, el.width)), { originalText: text });
      diagram.moved.add(el);
    } else if (isShape || el.type === "arrow") diagram.fitLabel(el, label);
    touch(el);
  }

  const before = diagram.live;
  const added = shapes.map((shape) => diagram.addShape(shape));
  const unplaced = added.filter((_, i) => shapes[i].x === undefined || shapes[i].y === undefined);
  const newArrows = arrows.map((arrow) => diagram.addArrow(arrow));

  let bends = new Map();
  if (unplaced.length) {
    const skip = new Set([...unplaced, ...unplaced.map((el) => diagram.labelOf(el)), ...newArrows, ...newArrows.map((a) => diagram.labelOf(a))]);
    const placed = [...new Set([...before, ...diagram.live])].filter((el) => !skip.has(el));
    const left = placed.length ? Math.min(...placed.map((el) => el.x)) : 0;
    const top = placed.length ? Math.max(...placed.map((el) => el.y + el.height)) + 80 : 0;
    bends = layOut(diagram, unplaced, newArrows, direction, Math.round(left), Math.round(top));
  }

  const isNew = new Set(newArrows);
  const pairs = new Map();
  const pair = (a) => [a.startBinding.elementId, a.endBinding.elementId].sort().join("\n");
  for (const a of newArrows) pairs.set(pair(a), (pairs.get(pair(a)) ?? 0) + 1);
  for (const arrow of newArrows) {
    diagram.route(arrow);
    const way = bends.get(arrow);
    // Straight is tidiest. Go around only when something is in the way.
    if (way && (pairs.get(pair(arrow)) > 1 || diagram.crossesAShape(arrow))) diagram.route(arrow, way);
  }

  // Existing arrows follow the shapes that moved, keeping bends drawn by hand
  // unless both ends moved.
  const follow = new Set([...diagram.moved].flatMap((el) => diagram.arrowsAt(el)));
  for (const arrow of follow) {
    if (isNew.has(arrow)) continue;
    const bothMoved = [arrow.startBinding, arrow.endBinding].every((b) => b && diagram.moved.has(diagram.byId.get(b.elementId)));
    const keep = bothMoved || arrow.elbowed ? [] : arrow.points.slice(1, -1).map(([px, py]) => [arrow.x + px, arrow.y + py]);
    diagram.route(arrow, keep);
  }
  return next;
}

export const buildScene = (spec) =>
  editScene({ type: "excalidraw", version: 2, elements: [], appState: { viewBackgroundColor: "#ffffff" }, files: {} }, spec);

const colorName = (el) =>
  COLORS.find((name) => PALETTE[name][0] === el.strokeColor && (!BOXES.includes(el.type) || PALETTE[name][1] === el.backgroundColor));

/** What an AI needs to understand a drawing and refer to its parts. */
export function outlineScene(scene) {
  const diagram = new Diagram(scene);
  const box = (el) => ({ x: Math.round(el.x), y: Math.round(el.y), width: Math.round(el.width), height: Math.round(el.height) });
  const text = (el) => el && (el.originalText ?? el.text);
  const outline = { shapes: [], arrows: [], other: [] };
  for (const el of diagram.live) {
    if (el.type === "text" && el.containerId && diagram.byId.has(el.containerId)) continue;
    const label = text(el.type === "text" ? el : diagram.labelOf(el));
    if (SHAPES.includes(el.type)) outline.shapes.push({ id: el.id, type: el.type, label, color: colorName(el), ...box(el) });
    else if (el.type === "arrow")
      outline.arrows.push({ id: el.id, from: el.startBinding?.elementId, to: el.endBinding?.elementId, label, color: colorName(el) });
    else outline.other.push({ id: el.id, type: el.type, ...box(el) });
  }
  return outline;
}
