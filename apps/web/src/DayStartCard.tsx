import { useEffect, useState, type ReactNode } from "react";
import type { Alert, JournalWeek } from "@cairn/shared";
import { AlertList } from "./Alerts.tsx";
import { getAlerts, getHistory, getJournalWeek, listBasics } from "./api.ts";
import { dayPlan } from "./daystart.ts";
import { dayStartDone, dayStartLater, dayStartOpen } from "./desktop.ts";
import { worthText } from "./game-totals.ts";
import { useGlance } from "./glance-data.ts";
import { loadPairing, type Pairing } from "./pairing.ts";
import { addDays, dateOf, weekRange } from "./tasks.ts";
import { useExtras } from "./server-info.ts";
import {
  AppWindowIcon,
  AwayNotice,
  Button,
  IconButton,
  minutesText,
  MoodFace,
  Notice,
  SectionTitle,
  TaskRow,
  UndoIcon,
  unsavedText,
  WarningIcon,
} from "./ui.tsx";
import {
  hasAnything,
  lastWeekOf,
  markWeekSeen,
  reviewWeek,
  weekSeen,
  type WeekReview,
} from "./week-review.ts";

/** How often, and how many times, to ask again while the week's key points are being written. */
const JOURNAL_RETRY_MS = 20_000;
const JOURNAL_RETRIES = 15;

type Week = { review: WeekReview; journal: JournalWeek };

/**
 * The day-start popup (SPEC 4.9d). On the first day start of a week, last week comes first (its
 * moods, basics, games and what the journal said), until Next moves on; then today, planned right
 * there: any server alerts, the events, the picks, and the top of the backlog to pick from. Each
 * part shows only when it has something.
 */
export function DayStartCard({ date }: { date: string }) {
  const lastWeek = lastWeekOf(date);
  // undefined: still loading; null: not paired.
  const [pairing, setPairing] = useState<Pairing | null | undefined>(undefined);
  // undefined: still loading; null: nothing to look back on (or already seen).
  const [week, setWeek] = useState<Week | null | undefined>(
    weekSeen() === lastWeek ? null : undefined,
  );

  const { key_points } = useExtras();

  useEffect(() => {
    void loadPairing().then(setPairing);
  }, []);

  useEffect(() => {
    if (!pairing || week !== undefined) return;
    Promise.all([
      getHistory(pairing, 7, addDays(lastWeek, 6)),
      listBasics(pairing),
      getJournalWeek(pairing, lastWeek),
    ])
      .then(([history, basics, journal]) => {
        const review = reviewWeek(lastWeek, history.days, basics.basics);
        const said = journal.entries > 0;
        setWeek(hasAnything(review) || said ? { review, journal } : null);
      })
      .catch(() => setWeek(null));
  }, [pairing, week, lastWeek]);

  // While the journal's key points are being written, ask again now and then.
  const writing = key_points && week?.journal.points === null;
  useEffect(() => {
    if (!pairing || !writing) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      if (tries > JOURNAL_RETRIES) return clearInterval(timer);
      void getJournalWeek(pairing, lastWeek).then((journal) => {
        if (journal.points !== null) {
          clearInterval(timer);
          setWeek((w) => (w ? { ...w, journal } : w));
        }
      });
    }, JOURNAL_RETRY_MS);
    return () => clearInterval(timer);
  }, [pairing, writing, lastWeek]);

  if (!pairing || week === undefined) return null;
  if (week) {
    return (
      <LastWeek
        week={week}
        onNext={() => {
          markWeekSeen(lastWeek);
          setWeek(null);
        }}
      />
    );
  }
  return <Today date={date} pairing={pairing} />;
}

const DAY_NAMES = { month: "short", day: "numeric", weekday: "short" } as const;

/** The popup's top: what it's about over the title, as on a check-in. */
function Head({
  context,
  title,
  children,
}: {
  context: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="day-start-head">
      <div>
        <p className="context">{context}</p>
        <h2 className="title">{title}</h2>
      </div>
      {children}
    </div>
  );
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="day-start-section" aria-label={label}>
      <SectionTitle>{label}</SectionTitle>
      {children}
    </section>
  );
}

/** Last week at a glance. Later brings it back with the next day start; Next moves on. */
function LastWeek({ week, onNext }: { week: Week; onNext: () => void }) {
  const { review, journal } = week;
  const { key_points } = useExtras();
  // Without a model, points that aren't there yet are only a transcript on its way.
  const said = journal.entries > 0 && (key_points || journal.points !== null);
  return (
    <div className="checkin day-start week-review">
      <Head context={weekRange(review.start)} title="Last week" />
      <WeekTable review={review} />
      {review.games.length > 0 && (
        <Section label="Games">
          <ul className="plain-list week-review-games">
            {review.games.map((g) => {
              const worth = worthText(g.worth);
              return (
                <li key={g.name}>
                  <span className="week-review-name">{g.name}</span>
                  <span className="week-review-time">{minutesText(g.minutes)}</span>
                  {worth && <span className="hint">Worth it: {worth}</span>}
                </li>
              );
            })}
          </ul>
        </Section>
      )}
      {said && (
        <Section label="Journal">
          {journal.points === null ? (
            <p className="hint">Being written</p>
          ) : (
            <ul className="week-review-points">
              {journal.points.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </Section>
      )}
      <div className="links">
        <Button kind="quiet" onClick={() => void dayStartLater()}>
          Later
        </Button>
        <Button onClick={onNext}>Next</Button>
      </div>
    </div>
  );
}

/** Monday to Sunday: each day's face, and under it a dot per basic, filled when it was done. */
function WeekTable({ review }: { review: WeekReview }) {
  return (
    <table className="week-review-table">
      <thead>
        <tr>
          <td />
          {review.moods.map((m) => (
            <th key={m.date} scope="col">
              {m.day}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">Mood</th>
          {review.moods.map((m) => (
            <td key={m.date}>
              {m.mood === null ? (
                <span className="week-review-none" role="img" aria-label="No check-in">
                  –
                </span>
              ) : (
                <MoodFace mood={m.mood} />
              )}
            </td>
          ))}
        </tr>
        {review.basics.map((b) => (
          <tr key={b.id}>
            <th scope="row">{b.label}</th>
            {b.days.map((done, i) => (
              <td key={review.moods[i]!.date}>
                {done !== null && (
                  <span
                    className={done ? "week-review-dot is-done" : "week-review-dot"}
                    role="img"
                    aria-label={done ? "Done" : "Not done"}
                  />
                )}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Today: its events, the picks, and the top of the backlog to pick from. */
function Today({ date, pairing }: { date: string; pairing: Pairing }) {
  /** What wasn't saved. The window is as tall as its content, so there's no room for a toast. */
  const [unsaved, setUnsaved] = useState<string[]>([]);
  const { today, error, away, done, pick, unpick } = useGlance(pairing, {
    saved: (what) => setUnsaved((all) => all.filter((w) => w !== what)),
    notSaved: (what) => setUnsaved((all) => [...all.filter((w) => w !== what), what]),
  });
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const { calendar } = useExtras();
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    getAlerts(pairing).then(
      (r) => setAlerts(r.alerts),
      () => undefined,
    );
  }, [pairing]);

  if (!today && !error && !away) return null;
  const plan = today && dayPlan(today, now);
  const events = calendar && plan ? plan.events : [];

  return (
    <div className="checkin day-start">
      <Head context={dateOf(date).toLocaleDateString("en-US", DAY_NAMES)} title="Today">
        <IconButton label="Open Cairn" onClick={() => void dayStartOpen()}>
          <AppWindowIcon />
        </IconButton>
      </Head>
      <AlertList alerts={alerts} serverUrl={pairing.server_url} />
      {error && <p className="error">{error}</p>}
      {away && <AwayNotice tasks={today !== null} />}
      {!away && unsaved.length > 0 && (
        <Notice icon={<WarningIcon />} title={unsavedText(unsaved)} />
      )}
      {plan && (
        <>
          {events.length > 0 && (
            <ul className="plain-list day-start-events" aria-label="Events">
              {events.map((e) => (
                <li key={e.id} className={e.now ? "day-start-event current" : "day-start-event"}>
                  <span className="agenda-title">{e.title}</span>
                  <span className="event-timing">{e.time}</span>
                </li>
              ))}
              {plan.moreEvents > 0 && <li className="hint">{plan.moreEvents} more</li>}
            </ul>
          )}
          {plan.picks.length > 0 && (
            <Section label="Today's picks">
              <ul className="plain-list">
                {plan.picks.map((t) => (
                  <TaskRow
                    key={t.id}
                    task={t}
                    onDone={done}
                    tools={
                      <IconButton label="Move to backlog" onClick={() => unpick(t)}>
                        <UndoIcon />
                      </IconButton>
                    }
                  />
                ))}
              </ul>
              {plan.morePicks > 0 && <p className="hint">{plan.morePicks} more</p>}
            </Section>
          )}
          {plan.tasks.length > 0 && (
            <Section label={`Backlog · ${plan.backlog}`}>
              <ul className="plain-list day-start-backlog">
                {plan.tasks.map((t) => (
                  <TaskRow
                    key={t.id}
                    task={t}
                    pinned
                    onDone={done}
                    tools={
                      <Button
                        kind="quiet"
                        size="sm"
                        aria-label={`Pick: ${t.title}`}
                        onClick={() => pick(t)}
                      >
                        Pick
                      </Button>
                    }
                  />
                ))}
              </ul>
            </Section>
          )}
          {events.length + plan.picks.length + plan.tasks.length === 0 && (
            <p className="hint">Nothing planned</p>
          )}
        </>
      )}
      <div className="links">
        <Button kind="quiet" onClick={() => void dayStartLater()}>
          Later
        </Button>
        <Button onClick={() => void dayStartDone()}>Done</Button>
      </div>
    </div>
  );
}
