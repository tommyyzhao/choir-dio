import { render } from "preact";
import "./styles/app.css";
import { applyDesignStyleToDocument } from "./theme/styles.js";
import { App } from "./ui/App.js";

applyDesignStyleToDocument();

const root = document.getElementById("app");
if (root) {
  render(<App />, root);
}

if (typeof window !== "undefined" && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
