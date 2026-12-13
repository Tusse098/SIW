import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "./api.js";

// ---------- routing ----------

const subscribePath = (fn) => {
  addEventListener("popstate", fn);
  return () => removeEventListener("popstate", fn);
};
export const usePath = () => useSyncExternalStore(subscribePath, () => location.pathname);

export function navigate(path, { replace = false } = {}) {
  if (path === location.pathname) return;
  history[replace ? "replaceState" : "pushState"](null, "", path);
  dispatchEvent(new PopStateEvent("popstate"));
}

/** Props for a real link that navigates without reloading the page. */
export const linkTo = (path) => ({
  href: path,
  onClick: (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
    event.preventDefault();
    navigate(path);
  },
});

// ---------- theme ----------

const darkQuery = matchMedia("(prefers-color-scheme: dark)");
const themeListeners = new Set();
const readTheme = () => localStorage.getItem("theme") ?? (darkQuery.matches ? "dark" : "light");
const applyTheme = () => {
  document.documentElement.dataset.theme = readTheme();
  for (const fn of themeListeners) fn();
};
darkQuery.addEventListener("change", applyTheme);
applyTheme();

export const useTheme = () =>
  useSyncExternalStore(
    (fn) => {
      themeListeners.add(fn);
      return () => themeListeners.delete(fn);
    },
    readTheme,
  );
export function toggleTheme() {
  localStorage.setItem("theme", readTheme() === "dark" ? "light" : "dark");
  applyTheme();
}

// ---------- autosave ----------

// Saves still on their way to the server, so reopening a document waits for them.
const pending = new Map();
export const whenSaved = (id) => pending.get(id) ?? Promise.resolve();

/**
 * Saves shortly after the last change. `read` returns the body to save.
 * status: saved | saving | conflict | error
 */
export function useAutosave(doc, read, delay) {
  const [status, setStatus] = useState("saved");
  const self = useRef(null);
  self.current ??= { version: doc.version, dirty: false, conflict: false, timer: 0, running: null };
  const readRef = useRef(read);
  readRef.current = read;

  const flush = useCallback((options) => {
    const s = self.current;
    clearTimeout(s.timer);
    if (s.running) return s.running;
    if (!s.dirty || s.conflict) return Promise.resolve();
    s.running = (async () => {
      let retry = false;
      while (s.dirty && !s.conflict && !retry) {
        s.dirty = false;
        try {
          const body = await readRef.current();
          const saved = await api("PUT", `/documents/${doc.id}/content`, { ...body, baseVersion: s.version }, options);
          s.version = saved.version;
        } catch (err) {
          s.dirty = true;
          if (err.status === 409) s.conflict = true;
          else if (err.status === 404) s.dirty = false; // deleted: nothing left to save to
          else retry = true;
        }
      }
      s.running = null;
      pending.delete(doc.id);
      setStatus(s.conflict ? "conflict" : retry ? "error" : "saved");
      if (retry) s.timer = setTimeout(flush, 5000);
    })();
    pending.set(doc.id, s.running);
    return s.running;
  }, [doc.id]);

  const changed = useCallback(() => {
    const s = self.current;
    s.dirty = true;
    if (s.conflict) return;
    setStatus("saving");
    clearTimeout(s.timer);
    s.timer = setTimeout(flush, delay);
  }, [flush, delay]);

  useEffect(() => {
    const s = self.current;
    // Keeps retrying even after leaving the page, so an outage doesn't lose work.
    const onHide = () => flush({ keepalive: true });
    const onUnload = (event) => {
      if (!s.dirty && !s.running) return;
      flush({ keepalive: true });
      event.preventDefault();
    };
    addEventListener("pagehide", onHide);
    addEventListener("beforeunload", onUnload);
    return () => {
      removeEventListener("pagehide", onHide);
      removeEventListener("beforeunload", onUnload);
      flush();
    };
  }, [flush]);

  return {
    status,
    changed,
    flush,
    isDirty: () => self.current.dirty || Boolean(self.current.running),
    version: () => self.current.version,
    markConflict: () => {
      self.current.conflict = true;
      setStatus("conflict");
    },
    /** Save over whatever is on the server. */
    keepMine: async () => {
      const latest = await api("GET", `/documents/${doc.id}`);
      Object.assign(self.current, { version: latest.version, conflict: false, dirty: true });
      setStatus("saving");
      await flush();
    },
    /** Throw away local changes; the caller reloads the document. */
    discard: () => Object.assign(self.current, { dirty: false, conflict: false }),
  };
}

// ---------- misc ----------

/** [ref, whether that element is at least `width` pixels wide] */
export function useRoom(width) {
  const ref = useRef(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const measure = () => setWide(ref.current.clientWidth >= width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [width]);
  return [ref, wide];
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
export function ago(date) {
  const seconds = (new Date(date) - Date.now()) / 1000;
  for (const [unit, size] of [["year", 31536000], ["month", 2592000], ["day", 86400], ["hour", 3600], ["minute", 60]])
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  return "just now";
}

export const docPath = (doc) => `/p/${doc.project_id}/${doc.id}`;
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
