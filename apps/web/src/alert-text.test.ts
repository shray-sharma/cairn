import { CAIRN_REFUSED, type Alert } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import { alertFix, alertText } from "./alert-text.ts";

const TAILNET = "https://pc.example.ts.net";

describe("alertText", () => {
  it("points at Tailscale when the phone hasn't synced, if that's how it gets here", () => {
    const alert = {
      id: "phone_not_synced" as const,
      message: "The phone hasn't synced in 7 days.",
      since: null,
    };
    expect(alertText(alert, TAILNET)).toBe(
      "The phone hasn't synced in 7 days. Check Tailscale on the phone.",
    );
    expect(alertText(alert, "http://127.0.0.1:4181")).toBe("The phone hasn't synced in 7 days.");
  });

  it("points at Google Drive when the off-site copy failed or is stale", () => {
    expect(
      alertText(
        { id: "offsite_failed", message: "The last off-site backup failed.", since: null },
        TAILNET,
      ),
    ).toBe("The last off-site backup failed. Check that Google Drive is running and signed in.");
  });

  it("shows other messages as they are", () => {
    expect(
      alertText({ id: "backup_failed", message: "The last backup failed.", since: null }, TAILNET),
    ).toBe("The last backup failed.");
  });
});

const alert = (id: Alert["id"], message: string): Alert => ({ id, message, since: null });

describe("an alert that's fixed in Settings", () => {
  it("says what's wrong, and its button opens the page", () => {
    const backups = alert(
      "backup_not_configured",
      "Backups aren't set up. That's in Settings on the PC.",
    );
    expect(alertText(backups, TAILNET)).toBe("Backups aren't set up.");
    expect(alertFix(backups)).toEqual({ page: "server", label: "Set up" });

    const calendar = alert(
      "calendar_reauth",
      "Calendar sync needs re-auth. Reconnect in Settings on the PC.",
    );
    expect(alertText(calendar, TAILNET)).toBe("Google sign-in expired.");
    expect(alertFix(calendar)).toEqual({ page: "calendar", label: "Reconnect" });
  });

  it("keeps the server's message where that says it all", () => {
    for (const id of ["backup_failed", "backup_stale"] as const) {
      const backup = alert(id, "Last backup was 3 days ago.");
      expect(alertText(backup, TAILNET)).toBe("Last backup was 3 days ago.");
      expect(alertFix(backup)).toEqual({ page: "server", label: "Open" });
    }
  });

  it("doesn't offer to reconnect when Google refuses Cairn itself", () => {
    const refused: Alert = {
      ...alert("calendar_reauth", "Google isn't accepting Cairn. Events aren't up to date."),
      cause: CAIRN_REFUSED,
    };
    expect(alertText(refused, TAILNET)).toBe(refused.message);
    expect(alertFix(refused)).toBeNull();
    // A cause this version doesn't know goes by the id.
    expect(alertFix({ ...refused, cause: "something_new" })?.label).toBe("Reconnect");
  });

  it("has no button for one that's fixed elsewhere", () => {
    expect(alertFix(alert("phone_not_synced", "The phone hasn't synced in 7 days."))).toBeNull();
    expect(alertFix(alert("offsite_failed", "The last off-site backup failed."))).toBeNull();
  });
});
