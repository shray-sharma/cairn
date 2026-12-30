import type { ScheduleSlot } from "@cairn/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckinCard } from "./CheckinCard.tsx";
import { checkinContext, isPast, onCheckinChanged, type CheckinContext } from "./desktop.ts";

const slotKey = (s: ScheduleSlot | null) => s && `${s.slot}|${s.logical_date}`;

/**
 * A check-in waiting for an answer, shown at the top of the main and Glance windows (SPEC 4.4).
 * Glance also passes `unanswered`, today's latest one nobody answered, offered when none is
 * waiting here: it was missed, or went to the phone.
 */
export function InlineCheckin({ unanswered = null }: { unanswered?: ScheduleSlot | null }) {
  const [ctx, setCtx] = useState<CheckinContext | null>(null);
  /**
   * Answering here makes the shell report no waiting check-in, but the card stays until it says
   * it's finished (the mood is in, basics can still be ticked). Answered elsewhere, it goes.
   */
  const answeredHere = useRef(false);

  // Glance refreshes every 30 s; only a different check-in matters.
  const [offered, setOffered] = useState(unanswered);
  if (slotKey(offered) !== slotKey(unanswered)) setOffered(unanswered);

  const load = useCallback(
    () =>
      checkinContext(false, offered).then((next) =>
        setCtx((current) => next ?? (answeredHere.current ? current : null)),
      ),
    [offered],
  );
  useEffect(() => {
    void load();
    return onCheckinChanged(() => void load());
  }, [load]);

  if (!ctx) return null;
  return (
    <section
      aria-label="Check-in"
      className={[
        "inline-checkin",
        ctx.slot.slot === "late_night" && "night",
        isPast(ctx.slot) && "is-past",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <CheckinCard
        key={slotKey(ctx.slot)}
        ctx={ctx}
        onAnswered={() => {
          answeredHere.current = true;
        }}
        onFinished={() => {
          answeredHere.current = false;
          void load();
        }}
      />
    </section>
  );
}
