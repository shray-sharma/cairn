import { startsWithBreaks } from "@cairn/shared";
import { useState } from "react";
import { answerAsk, answerBreak, type ActivityPopup } from "./desktop.ts";
import { Button, IconButton, Switch, XIcon } from "./ui.tsx";

/** The popup's card for a break reminder or a question about a game (SPEC 4.6, 4.6a). */
export function ActivityCard({ popup }: { popup: ActivityPopup }) {
  switch (popup.kind) {
    case "break":
      return (
        <div className="checkin">
          <div className="checkin-head">
            <h2 className="title">Time to stand up</h2>
            <IconButton label="Skip" onClick={() => void answerBreak("dismissed")}>
              <XIcon />
            </IconButton>
          </div>
          <p className="day-start-line">{popup.minutes} min at the desk.</p>
          <div className="choices">
            <Button onClick={() => void answerBreak("done")}>Done</Button>
            <Button kind="secondary" onClick={() => void answerBreak("snoozed")}>
              Snooze 10m
            </Button>
          </div>
        </div>
      );
    case "worth_it":
      return (
        <div className="checkin">
          <p className="context">{popup.game}</p>
          <h2 className="title">Worth it?</h2>
          <div className="choices">
            {(["yes", "meh", "no"] as const).map((value) => (
              <Button
                key={value}
                kind="secondary"
                size="touch"
                onClick={() => void answerAsk(value)}
              >
                {value === "yes" ? "Yes" : value === "meh" ? "Meh" : "No"}
              </Button>
            ))}
          </div>
          <div className="links">
            <Button kind="quiet" onClick={() => void answerAsk(null)}>
              Skip
            </Button>
          </div>
        </div>
      );
    case "add_game":
      return <AddGameCard key={popup.exe} exe={popup.exe} breaks={popup.breaks} />;
  }
}

/** The offer to add a game. With break reminders on, it also asks whether they may interrupt it. */
function AddGameCard({ exe, breaks }: { exe: string; breaks: boolean }) {
  const [during, setDuring] = useState(startsWithBreaks([exe]));
  return (
    <div className="checkin">
      <h2 className="title">Add {exe} to your games?</h2>
      {breaks && (
        <Switch label="Break reminders while playing" checked={during} onChange={setDuring} />
      )}
      <div className="links">
        <Button kind="quiet" onClick={() => void answerAsk("no")}>
          No
        </Button>
        <Button onClick={() => void answerAsk("yes", breaks ? during : undefined)}>Yes</Button>
      </div>
    </div>
  );
}
