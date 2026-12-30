import { runCheckinTick } from "./checkins.ts";
import type { Db } from "./db/client.ts";
import { errorFields, type Logger } from "./log.ts";
import { startDayBoundaryChange } from "./settings.ts";
import { rollForward, startDay } from "./tasks.ts";

const TICK_MS = 60 * 1000;

export type Job = { name: string; run: (now: () => Date) => void | Promise<void> };

/**
 * Runs the idempotent background jobs once at startup and then every minute. Each job catches its
 * own errors so one failure never stops the others or the server.
 */
export function startScheduler(deps: {
  db: Db;
  log: Logger;
  jobs?: Job[];
  now?: () => Date;
}): () => void {
  const now = deps.now ?? (() => new Date());
  const jobs: Job[] = [
    // First, so the other jobs see the new day boundary on the minute it starts.
    {
      name: "day-boundary",
      run: (clock) => {
        if (startDayBoundaryChange(deps.db, clock())) deps.log.info("day boundary changed");
      },
    },
    { name: "check-ins", run: (clock) => runCheckinTick(deps.db, clock()) },
    {
      name: "roll-forward",
      run: (clock) => {
        const rolled = rollForward(deps.db, clock());
        if (rolled > 0) deps.log.info("picks rolled forward", { count: rolled });
      },
    },
    // After roll-forward, so yesterday's picks are out before today's are added.
    {
      name: "day-start",
      run: (clock) => {
        const picked = startDay(deps.db, clock());
        if (picked > 0) deps.log.info("planned tasks picked", { count: picked });
      },
    },
    ...(deps.jobs ?? []),
  ];
  const tick = () => {
    for (const job of jobs) {
      const failed = (err: unknown) =>
        deps.log.error("scheduled job failed", { job: job.name, ...errorFields(err) });
      try {
        const result = job.run(now);
        if (result) result.catch(failed);
      } catch (err) {
        failed(err);
      }
    }
  };
  tick();
  const timer = setInterval(tick, TICK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
