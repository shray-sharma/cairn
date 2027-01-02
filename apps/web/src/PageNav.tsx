import { openJournal, trayAction } from "./desktop.ts";
import { useExtras } from "./server-info.ts";
import { keysFor, useShortcuts } from "./Shortcuts.tsx";
import { inBrowser } from "./shell.ts";
import {
  GearIcon,
  GlanceIcon,
  HistoryIcon,
  IconButton,
  MicIcon,
  PenIcon,
  PlusIcon,
} from "./ui.tsx";

export type Page = "plan" | "history" | "settings";

/**
 * The icons at the right of every page's header, in the same place on each: adding (the capture
 * window), the journal (a mic, or a pen without voice), History and Settings. In a browser also
 * Glance, which the tray opens on a PC. The page you're on is marked, and clicking it does nothing.
 */
export function PageNav({ current, onPage }: { current: Page; onPage: (page: Page) => void }) {
  const go = (page: Page) => () => {
    if (page !== current) onPage(page);
  };
  const { voice } = useExtras();
  const addKeys = keysFor(useShortcuts(), "capture");
  return (
    <nav className="row page-nav" aria-label="Pages">
      <IconButton
        label={addKeys ? `Add (${addKeys})` : "Add"}
        onClick={() => void trayAction("capture")}
      >
        <PlusIcon />
      </IconButton>
      <IconButton label="New journal entry" onClick={() => void openJournal()}>
        {voice ? <MicIcon /> : <PenIcon />}
      </IconButton>
      {inBrowser && (
        <IconButton label="Glance" onClick={() => void trayAction("glance")}>
          <GlanceIcon />
        </IconButton>
      )}
      <IconButton
        label="History"
        aria-current={current === "history" ? "page" : undefined}
        onClick={go("history")}
      >
        <HistoryIcon />
      </IconButton>
      <IconButton
        label="Settings"
        aria-current={current === "settings" ? "page" : undefined}
        onClick={go("settings")}
      >
        <GearIcon />
      </IconButton>
    </nav>
  );
}
