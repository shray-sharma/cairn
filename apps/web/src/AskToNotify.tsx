// In a browser, once: whether check-ins may send a notification (SPEC 4.18). Settings has it too.
import { useSyncExternalStore } from "react";
import { readKept } from "./browser/checkins.ts";
import { setNotifications, useNotifications } from "./browser/notifications.ts";
import { onCheckinChanged } from "./desktop.ts";
import { Button } from "./ui.tsx";

const anyCheckins = () => readKept()?.schedule.checkins_on ?? false;

export function AskToNotify() {
  const notifications = useNotifications();
  // With every check-in off there's nothing to ask about.
  const any = useSyncExternalStore(onCheckinChanged, anyCheckins);
  if (notifications !== "new" || !any) return null;
  return (
    <div className="update-line">
      <p className="update-line-text">Get a notification when a check-in is due?</p>
      <Button kind="quiet" onClick={() => void setNotifications(false)}>
        No
      </Button>
      <Button kind="secondary" onClick={() => void setNotifications(true)}>
        Yes
      </Button>
    </div>
  );
}
