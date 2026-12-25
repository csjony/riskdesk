import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { demoBackend } from "./backend";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);
demoBackend()
  .then((b) => root.render(<StrictMode><App backend={b} /></StrictMode>))
  .catch((e) => root.render(<p className="fatal">Couldn't load the demo data: {String(e)}</p>));
