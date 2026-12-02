import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { QuickApp } from "./components/quick/quick-app";
import { isQuickWindow } from "./lib/quick";
import "./index.css";
import "./stores/theme-store"; // applies the saved theme before first render

// The main window on macOS is translucent behind its backdrop (vibrancy in src/main/windows.ts).
if (!isQuickWindow && navigator.platform.toLowerCase().includes("mac")) document.documentElement.classList.add("vibrant");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isQuickWindow ? <QuickApp /> : <App />}
  </React.StrictMode>,
);
