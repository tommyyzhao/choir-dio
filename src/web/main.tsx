import { render } from "preact";
import "./styles/app.css";
import { applyPaletteToDocument } from "./theme/palettes.js";
import { App } from "./ui/App.js";

applyPaletteToDocument();

const root = document.getElementById("app");
if (root) {
  render(<App />, root);
}

if (typeof window !== "undefined" && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
