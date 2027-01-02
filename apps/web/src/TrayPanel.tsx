// The tray panel (SPEC 4.9): Cairn's own menu, opened by either click on the tray icon in place of
// the native one. The window is made once, hidden, at startup; a click only places and shows it.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  closeTray,
  fitTray,
  glanceInView,
  glanceState,
  pauseReminders,
  trayAction,
} from "./desktop.ts";
import { sendKept } from "./journal-upload.ts";
import { keysFor, useShortcuts } from "./Shortcuts.tsx";

const PAUSE_MINUTES = 60;

export function TrayPanel() {
  const [glanceSeen, setGlanceSeen] = useState(false);
  const [paused, setPaused] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // Here, because this window is loaded whenever Cairn is running.
  useEffect(sendKept, []);
  const shortcuts = useShortcuts();

  // The labels follow what's true each time the panel comes up.
  useEffect(() => {
    const refresh = () => {
      void glanceInView().then(setGlanceSeen);
      void glanceState().then((s) => setPaused(s.paused_until !== null));
    };
    refresh();
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") void closeTray();
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("keydown", close);
    };
  }, []);

  // The window takes the menu's height.
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const fit = () => void fitTray(Math.ceil(el.getBoundingClientRect().height));
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /** Each with its shortcut, if it has one that works. */
  const items: [string, () => void, (string | null)?][] = [
    ["Open Cairn", () => void trayAction("open")],
    ["Capture", () => void trayAction("capture"), keysFor(shortcuts, "capture")],
    ["Journal", () => void trayAction("journal")],
    [
      glanceSeen ? "Hide Glance" : "Show Glance",
      () => void trayAction("glance"),
      keysFor(shortcuts, "glance"),
    ],
    [
      paused ? "Resume reminders" : "Pause reminders 1h",
      () => void pauseReminders(paused ? null : PAUSE_MINUTES).then(closeTray),
    ],
    ["Quit", () => void trayAction("quit")],
  ];

  return (
    <nav ref={root} className="tray-panel tray-menu" aria-label="Cairn">
      {items.map(([label, run, keys]) => (
        <button
          key={label}
          type="button"
          className="menu-option"
          aria-keyshortcuts={keys?.replace("Ctrl", "Control")}
          onClick={run}
        >
          <span className="menu-option-label">{label}</span>
          {keys && (
            <span className="menu-option-keys" aria-hidden="true">
              {keys}
            </span>
          )}
        </button>
      ))}
    </nav>
  );
}
