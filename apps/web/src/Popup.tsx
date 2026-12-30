import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { ActivityCard } from "./ActivityCards.tsx";
import { CheckinCard } from "./CheckinCard.tsx";
import { DayStartCard } from "./DayStartCard.tsx";
import {
  activityPopup,
  checkinContext,
  dayStartDate,
  dismissPopup,
  fitPopup,
  focusPopup,
  onCheckinChanged,
  onPopupHidden,
  type ActivityPopup,
  type CheckinContext,
} from "./desktop.ts";

/** Kept free above and below the popup, as in the shell (POPUP_MARGIN). */
const EDGE = 16;

/**
 * The bottom-right popup (components/Popup): a check-in, a break or a question about a game
 * (SPEC 4.6), or the day start (SPEC 4.9d). The shell
 * opens it without focus and closes it on answer, expiry or hand-off; this page only renders the
 * card and reports its height.
 */
export function Popup() {
  const [ctx, setCtx] = useState<CheckinContext | null>(null);
  const [dayStart, setDayStart] = useState<string | null>(null);
  const [activity, setActivity] = useState<ActivityPopup | null>(null);

  useEffect(() => {
    const load = () => {
      void checkinContext(true).then(setCtx);
      void dayStartDate().then(setDayStart);
      void activityPopup().then(setActivity);
    };
    load();
    return onCheckinChanged(load);
  }, []);

  const late = ctx?.slot.slot === "late_night";
  useLayoutEffect(() => {
    document.body.className = late ? "popup popup-night" : "popup";
  }, [late]);

  // Fit the window to the content whenever it changes size (e.g. the 2am follow-up).
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const fit = () => {
      const height = Math.ceil(el.getBoundingClientRect().height);
      // The shell stops at the screen's height; what's left then scrolls.
      // A frame later: the scrollbar it brings changes the size this is being told about.
      requestAnimationFrame(() =>
        document.body.toggleAttribute("data-tall", height > screen.availHeight - 2 * EDGE),
      );
      void fitPopup(height);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  if (activity && !ctx) {
    return (
      <div ref={measure} className="popup-frame">
        <ActivityCard popup={activity} />
      </div>
    );
  }
  if (dayStart && !ctx) {
    return (
      <div ref={measure} className="popup-frame">
        <DayStartCard date={dayStart} />
      </div>
    );
  }
  if (!ctx) return null;
  return (
    <div ref={measure} className="popup-frame">
      <CheckinCard
        key={`${ctx.slot.slot}|${ctx.slot.logical_date}`}
        ctx={ctx}
        onFinished={() => void dismissPopup()}
        onNoteOpened={() => void focusPopup()}
        whenHidden={onPopupHidden}
      />
    </div>
  );
}
