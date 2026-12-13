import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { api, connectEvents, onSignedOut } from "./api.js";
import { usePath } from "./hooks.js";
import Login from "./Login.jsx";
import Home from "./Home.jsx";
import Settings from "./Settings.jsx";
import QuickSwitcher from "./QuickSwitcher.jsx";

const Workspace = lazy(() => import("./Workspace.jsx"));

export default function App() {
  const [auth, setAuth] = useState(null);
  const [error, setError] = useState("");
  const check = useCallback(
    () => api("GET", "/auth/status").then(setAuth, (err) => setError(err.message)),
    [],
  );
  useEffect(() => {
    onSignedOut(() => setAuth((a) => ({ ...a, signedIn: false })));
    check();
  }, [check]);

  if (error) return <div className="center"><p>{error}</p><button className="button" onClick={() => location.reload()}>Try again</button></div>;
  if (!auth) return null;
  if (!auth.signedIn) return <Login needsSetup={auth.needsSetup} onDone={check} />;
  return <SignedIn onSignOut={check} />;
}

function SignedIn({ onSignOut }) {
  const path = usePath();
  const [searching, setSearching] = useState(false);
  useEffect(connectEvents, []);

  useEffect(() => {
    const onKey = (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
      // Excalidraw uses Ctrl+K itself, and the console should get every key.
      if (event.target.closest?.(".excalidraw, .xterm")) return;
      event.preventDefault();
      setSearching(true);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);

  const project = /^\/p\/(\d+)(?:\/(\d+|overview|map))?$/.exec(path);
  const openSearch = () => setSearching(true);
  return (
    <>
      {project ? (
        <Suspense fallback={null}>
          <Workspace key={project[1]} projectId={Number(project[1])} docId={Number(project[2]) || null} view={project[2]} onSearch={openSearch} />
        </Suspense>
      ) : path === "/settings" ? (
        <Settings onSignOut={onSignOut} />
      ) : (
        <Home archived={path === "/archive"} onSearch={openSearch} />
      )}
      {searching && <QuickSwitcher projectId={project ? Number(project[1]) : null} onClose={() => setSearching(false)} />}
    </>
  );
}
