// The Plan view's left column: the selected day's picks, basics, schedule and backlog.
import { MAX_PICKS, type CalendarEvent, type Task, type TodayResponse } from "@cairn/shared";
import { TaskTools, type TaskToolActions } from "./TaskTools.tsx";
import { useState } from "react";
import { AllDayEvents, TimedEvents } from "./Events.tsx";
import { startDrag, useDropZone, useFold } from "./hooks.ts";
import { Collapse } from "./motion.tsx";
import { placeAt, shortDate, weekday } from "./tasks.ts";
import {
  Button,
  Chip,
  Chips,
  FoldTitle,
  RepeatMark,
  SectionTitle,
  TaskRow,
  TextInput,
} from "./ui.tsx";
import { useUnsaved } from "./unsaved.ts";

export type Actions = {
  done: (t: Task, done: boolean) => void;
  star: (t: Task, starred: boolean) => void;
  edit: (t: Task, title: string, description: string | null) => void;
  setPicks: (ids: string[]) => void;
  pick: (t: Task) => void;
  rolled: (t: Task, choice: "keep" | "goals" | "drop") => void;
  /** Move to Goals: a long-term task, out of the backlog (status someday). */
  toGoals: (t: Task) => void;
  today: string;
  repeat: TaskToolActions["repeat"];
  skip: (t: Task) => void;
  /** A goal back to the backlog. */
  fromGoals: (t: Task) => void;
  /** A task dropped on the backlog: unpick and unschedule it. */
  toBacklog: (id: string) => void;
  /** Delete: the task leaves every list and never counts as done (status dropped). */
  remove: (t: Task) => void;
  /** useLeaving's classes for a task row. */
  rowClass: (id: string) => string;
};

/** The row tools' actions from Plan's; `toBacklog` is the row's own way back to the backlog. */
function tools(actions: Actions, toBacklog: () => void = () => undefined): TaskToolActions {
  return {
    star: actions.star,
    remove: actions.remove,
    pick: actions.pick,
    toGoals: actions.toGoals,
    toBacklog,
    today: actions.today,
    repeat: actions.repeat,
    skip: actions.skip,
  };
}

/** The selected day's events, listed, with the week column's gaps for new ones. */
export function Schedule({
  date,
  events,
  isToday,
  now,
}: {
  date: string;
  events: CalendarEvent[];
  isToday: boolean;
  now: Date;
}) {
  return (
    <section className="day-section day-schedule" aria-label="Schedule">
      <SectionTitle>Schedule</SectionTitle>
      <AllDayEvents events={events} variant="row" />
      <TimedEvents
        date={date}
        events={events}
        isToday={isToday}
        now={now}
        variant="row"
        empty={events.length === 0 ? "No events" : undefined}
      />
    </section>
  );
}

export function Picks({
  day,
  actions,
  editable,
}: {
  day: TodayResponse;
  actions: Actions;
  editable: boolean;
}) {
  const ids = day.picks.map((t) => t.id);
  const zone = useDropZone((id, e) => {
    // Dropped on a pick: take its place. Dropped on the list: go last.
    const target = (e.target as HTMLElement).closest<HTMLElement>("[data-index]");
    const index = target ? Number(target.dataset.index) : ids.length;
    actions.setPicks(placeAt(ids, id, index, MAX_PICKS));
  });
  const firstOpen = day.picks.find((t) => t.status === "open");

  return (
    <section
      className={`day-section day-picks${zone.over ? " drop-over" : ""}`}
      aria-label="Picks"
      {...(editable ? zone.props : {})}
    >
      <SectionTitle>Picks · {day.picks.length}</SectionTitle>
      {day.picks.length === 0 && (
        <p className="hint">
          {editable ? "Pick from the backlog, or drag tasks here" : "No picks"}
        </p>
      )}
      <ol className="plain-list stack">
        {day.picks.map((task, i) => {
          const steps = day.subtasks.filter((s) => s.parent_id === task.id);
          return (
            <TaskRow
              key={task.id}
              task={task}
              variant="card"
              className={actions.rowClass(task.id)}
              emphasis={task === firstOpen}
              onDone={actions.done}
              onEdit={editable ? actions.edit : undefined}
              dataIndex={i}
              draggable={editable}
              onDragStart={(e) => startDrag(e, task.id)}
              onMove={
                editable
                  ? (by) => {
                      const to = i + by;
                      if (to >= 0 && to < ids.length) {
                        actions.setPicks(placeAt(ids, task.id, to, MAX_PICKS));
                      }
                    }
                  : undefined
              }
              tools={
                <TaskTools
                  task={task}
                  place="pick"
                  fixed={!editable}
                  actions={tools(actions, () => actions.setPicks(ids.filter((x) => x !== task.id)))}
                />
              }
            >
              {steps.length > 0 && (
                <ul className="plain-list steps">
                  {steps.map((s) => (
                    <TaskRow key={s.id} task={s} variant="compact" onDone={actions.done} />
                  ))}
                </ul>
              )}
            </TaskRow>
          );
        })}
      </ol>
    </section>
  );
}

function RolledQuestion({ task, actions }: { task: Task; actions: Actions }) {
  return (
    <li className="rolled">
      <span className="task-title">{task.title}</span>
      <span className="hint">Rolled over {task.rolled_count} times.</span>
      <span className="row row-end">
        <Button kind="secondary" size="sm" onClick={() => actions.rolled(task, "keep")}>
          Keep
        </Button>
        {task.repeat ? (
          <Button kind="secondary" size="sm" onClick={() => actions.skip(task)}>
            Skip this time
          </Button>
        ) : (
          <Button kind="secondary" size="sm" onClick={() => actions.rolled(task, "goals")}>
            Move to Goals
          </Button>
        )}
        <Button kind="quiet" size="sm" onClick={() => actions.rolled(task, "drop")}>
          Delete
        </Button>
      </span>
    </li>
  );
}

export function Backlog({
  day,
  actions,
  asking,
  onAdd,
  editable,
}: {
  day: TodayResponse;
  actions: Actions;
  /** The task whose Keep / Move to Goals / Delete question is showing. */
  asking: string | null;
  onAdd: (title: string) => Promise<boolean>;
  /** Whether tasks can be picked for this day (not a past day). */
  editable: boolean;
}) {
  const [title, setTitle] = useState("");
  useUnsaved(title.trim() !== "");
  const zone = useDropZone((id) => actions.toBacklog(id));
  // Tasks done today stay listed, struck through, until the day boundary.
  const open = day.backlog.filter((t) => t.status === "open").length;

  return (
    <section
      className={`day-section day-backlog${zone.over ? " drop-over" : ""}`}
      aria-label="Backlog"
      {...zone.props}
    >
      <SectionTitle>Backlog · {open}</SectionTitle>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) void onAdd(title).then((ok) => ok && setTitle(""));
        }}
      >
        <TextInput
          className="grow"
          aria-label="New task"
          placeholder="Add a task"
          value={title}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
        />
        <Button type="submit" kind="secondary" disabled={!title.trim()}>
          Add
        </Button>
      </form>
      {day.backlog.length === 0 && <p className="hint">Nothing in the backlog</p>}
      <div className="backlog-scroll">
        <ul className="plain-list stack">
          {day.backlog.map((t) =>
            asking === t.id ? (
              <RolledQuestion key={t.id} task={t} actions={actions} />
            ) : (
              <TaskRow
                key={t.id}
                task={t}
                variant="card"
                className={actions.rowClass(t.id)}
                onDone={actions.done}
                onEdit={actions.edit}
                pinned
                draggable
                onDragStart={(e) => startDrag(e, t.id)}
                repeatMark={false}
                note={
                  (t.repeat || t.scheduled_date) && (
                    <>
                      {t.repeat && <RepeatMark />}
                      {t.scheduled_date &&
                        `${weekday(t.scheduled_date)} ${shortDate(t.scheduled_date)}`}
                    </>
                  )
                }
                tools={
                  <TaskTools task={t} place="backlog" fixed={!editable} actions={tools(actions)} />
                }
              />
            ),
          )}
        </ul>
        <Goals goals={day.goals} actions={actions} />
        <Repeating tasks={day.repeating ?? []} actions={actions} />
      </div>
    </section>
  );
}

const GOALS_KEY = "cairn.plan.goals";

/**
 * Goals (SPEC 4.2): long-term tasks, moved here on purpose. Folded under the backlog, closed
 * until opened (remembered), with no count. Shown only once there's a goal.
 */
function Goals({ goals, actions }: { goals: Task[]; actions: Actions }) {
  const [open, setOpen] = useFold(GOALS_KEY, false);
  if (goals.length === 0) return null;
  return (
    <div className="goals" role="group" aria-label="Goals">
      <FoldTitle open={open} onToggle={setOpen}>
        Goals
      </FoldTitle>
      <Collapse open={open}>
        <ul className="plain-list stack goals-list">
          {goals.map((t) => (
            <TaskRow
              key={t.id}
              task={t}
              variant="card"
              className={actions.rowClass(t.id)}
              onDone={actions.done}
              onEdit={actions.edit}
              pinned
              tools={
                <TaskTools
                  task={t}
                  place="goal"
                  actions={tools(actions, () => actions.fromGoals(t))}
                />
              }
            />
          ))}
        </ul>
      </Collapse>
    </div>
  );
}

const REPEATING_KEY = "cairn.plan.repeating";

/**
 * Repeating tasks between their days (SPEC 4.2b), folded under Goals like it, each with its next
 * day. Shown only while there's one.
 */
function Repeating({ tasks, actions }: { tasks: Task[]; actions: Actions }) {
  const [open, setOpen] = useFold(REPEATING_KEY, false);
  if (tasks.length === 0) return null;
  return (
    <div className="goals" role="group" aria-label="Repeating">
      <FoldTitle open={open} onToggle={setOpen}>
        Repeating
      </FoldTitle>
      <Collapse open={open}>
        <ul className="plain-list stack goals-list">
          {tasks.map((t) => (
            <TaskRow
              key={t.id}
              task={t}
              variant="card"
              className={actions.rowClass(t.id)}
              onDone={actions.done}
              onEdit={actions.edit}
              repeatMark={false}
              end={t.scheduled_date && shortDate(t.scheduled_date)}
              tools={<TaskTools task={t} place="repeating" actions={tools(actions)} />}
            />
          ))}
        </ul>
      </Collapse>
    </div>
  );
}

export function Basics({
  day,
  done,
  onToggle,
}: {
  day: TodayResponse;
  done: Set<string>;
  onToggle: (basicId: string, on: boolean) => void;
}) {
  if (!day.is_today || day.basics.length === 0) return null;
  return (
    <section className="day-section day-basics" aria-label="Basics">
      <SectionTitle>Basics</SectionTitle>
      <Chips>
        {day.basics.map((b) => (
          <Chip
            key={b.id}
            label={b.label}
            on={done.has(b.id)}
            onToggle={(on) => onToggle(b.id, on)}
          />
        ))}
      </Chips>
    </section>
  );
}
