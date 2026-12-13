import { createRoot } from "react-dom/client";
import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/jetbrains-mono";
import "./styles.css";
import App from "./App.jsx";
import { DialogHost } from "./dialog.jsx";

// Excalidraw loads its fonts from this site rather than a CDN.
window.EXCALIDRAW_ASSET_PATH = "/";

createRoot(document.getElementById("root")).render(
  <>
    <App />
    <DialogHost />
  </>,
);
