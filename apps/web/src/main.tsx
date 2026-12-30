import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { installChrome } from "./chrome.ts";
import { Capture } from "./Capture.tsx";
import { Glance } from "./Glance.tsx";
import { Journal } from "./Journal.tsx";
import { Popup } from "./Popup.tsx";
import { TrayPanel } from "./TrayPanel.tsx";
import "@fontsource-variable/inter";
import "./tokens.css";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("No #root element");
installChrome();
createRoot(root).render(
  <StrictMode>
    <Route hash={location.hash} />
  </StrictMode>,
);

function Route({ hash }: { hash: string }) {
  switch (hash) {
    case "#popup":
      return <Popup />;
    case "#capture":
      return <Capture />;
    case "#journal":
      return <Journal />;
    case "#journal-write":
      return <Journal write />;
    case "#glance":
      return <Glance />;
    case "#tray":
      return <TrayPanel />;
    default:
      return <App />;
  }
}
