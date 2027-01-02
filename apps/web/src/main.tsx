import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { inPanel } from "./browser/windows.ts";
import { isEncrypted, startBrowser } from "./browser/start.ts";
import { installChrome } from "./chrome.ts";
import { Capture } from "./Capture.tsx";
import { Glance } from "./Glance.tsx";
import { Journal } from "./Journal.tsx";
import { NotEncrypted } from "./NotEncrypted.tsx";
import { Popup } from "./Popup.tsx";
import { inBrowser } from "./shell.ts";
import { TrayPanel } from "./TrayPanel.tsx";
import "@fontsource-variable/inter";
import "./tokens.css";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("No #root element");
installChrome();
const page = location.hash;
if (inBrowser) startBrowser(page !== "#glance");
createRoot(root).render(
  <StrictMode>{inBrowser ? <BrowserRoute hash={page} /> : <Route hash={page} />}</StrictMode>,
);

/** Capture and the journal are panels over the main page, each with its own page in a frame. */
function BrowserRoute({ hash }: { hash: string }) {
  if (!isEncrypted()) return <NotEncrypted />;
  return inPanel() || hash === "#glance" ? <Route hash={hash} /> : <App />;
}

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
