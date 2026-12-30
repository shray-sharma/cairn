// What Repeat and Skip this time send, the same from the Plan view and the Glance window.
import type { Task, TaskRepeat } from "@cairn/shared";
import { getToday, patchTask, putPicks, skipTask } from "./api.ts";
import type { Pairing } from "./pairing.ts";

/**
 * Sets how a task repeats and its next day. It's one of today's picks only if that day is today.
 * A null rule stops it repeating and leaves its day.
 */
export async function saveRepeat(
  pairing: Pairing,
  task: Task,
  repeat: TaskRepeat | null,
  date: string | null,
): Promise<void> {
  if (!repeat) {
    await patchTask(pairing, task.id, { repeat: null });
    return;
  }
  await patchTask(pairing, task.id, { repeat, scheduled_date: date });
  const today = await getToday(pairing);
  const ids = today.picks.map((t) => t.id);
  const isPick = ids.includes(task.id);
  if (isPick === (date === today.logical_date)) return;
  const next = isPick ? ids.filter((id) => id !== task.id) : [...ids, task.id];
  await putPicks(pairing, today.logical_date, next);
}

/** Skip this time. Returns its Undo: the task's day back, and its place among that day's picks. */
export async function skipOnce(pairing: Pairing, task: Task): Promise<() => Promise<void>> {
  const picked = task.pick_date;
  const ids = picked ? (await getToday(pairing, picked)).picks.map((t) => t.id) : [];
  await skipTask(pairing, task.id, task.scheduled_date);
  return async () => {
    await patchTask(pairing, task.id, { scheduled_date: task.scheduled_date });
    if (picked) await putPicks(pairing, picked, ids);
  };
}
