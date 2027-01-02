// A message whose fix is on another page has a button that opens it, in every window.
import { createContext, useContext } from "react";
import { openSettings, trayAction, type SettingsPage } from "./desktop.ts";
import { THIS_PC_FIRST } from "./shell.ts";
import { Button, type ButtonKind } from "./ui.tsx";

/** The page of Settings a message's fix is on, and what the button there is called. */
export type SettingsLink = { page: SettingsPage; label: string };

/** Something that went wrong, and where in Settings it's fixed, if it is. */
export type Problem = { text: string; fix?: SettingsLink };

/** Google doesn't take Cairn's sign-in any more, so nothing can be saved to the calendar. */
export const SIGN_IN_EXPIRED: Problem = {
  text: "Google sign-in expired",
  fix: { page: "calendar", label: "Reconnect" },
};

/** How a page of Settings is opened: by the shell, or by the main window itself. */
export const OpenSettings = createContext<(page: SettingsPage) => void>(
  (page) => void openSettings(page),
);

export function SettingsButton({ to, kind }: { to: SettingsLink; kind: ButtonKind }) {
  const open = useContext(OpenSettings);
  return (
    <Button kind={kind} size="sm" onClick={() => open(to.page)}>
      {to.label}
    </Button>
  );
}

/** A problem in the error color, with its button at the right. */
export function ProblemLine({ problem: { text, fix } }: { problem: Problem }) {
  if (!fix) return <p className="error">{text}</p>;
  return (
    <div className="message-line">
      <p className="error">{text}</p>
      <SettingsButton to={fix} kind="secondary" />
    </div>
  );
}

/** In a window that needs a server when there's none: the main window connects this PC. */
export function NotPaired() {
  return (
    <div className="message-line">
      <p className="hint">{THIS_PC_FIRST} isn't connected to a server</p>
      <Button kind="secondary" size="sm" onClick={() => void trayAction("open")}>
        Connect
      </Button>
    </div>
  );
}
