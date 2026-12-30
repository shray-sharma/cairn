import type { Task, TaskRepeat } from "@cairn/shared";
import { RepeatPicker } from "./Repeat.tsx";
import {
  ActionMenu,
  Button,
  FlagIcon,
  IconButton,
  ListPlusIcon,
  PinIcon,
  PinOffIcon,
  RepeatIcon,
  SkipIcon,
  TrashIcon,
  UndoIcon,
  usePopover,
  type MenuAction,
} from "./ui.tsx";

export type TaskToolActions = {
  /** Pin or unpin (the `starred` field): pinned tasks sort first in the backlog and Goals. */
  star: (t: Task, starred: boolean) => void;
  remove: (t: Task) => void;
  pick: (t: Task) => void;
  /** A pick or a goal back to the backlog. */
  toBacklog: (t: Task) => void;
  toGoals: (t: Task) => void;
  /** The logical date, for the repeat picker. */
  today: string;
  /** Set how it repeats and its next day; a null rule stops it repeating. */
  repeat: (t: Task, rule: TaskRepeat | null, date: string | null) => void;
  /** Skip this time: a repeating task moves to its next day. */
  skip: (t: Task) => void;
};

const more = (list: MenuAction[]) => <ActionMenu label="More actions" actions={list} />;

/**
 * A task row's tools (SPEC 4.2, 4.9), the same in Today and the Glance window: the usual move as a
 * button (Pick in the backlog, To backlog in Goals), the rest behind ⋯. They keep their room in the
 * row, so a long title wraps before them instead of running under them. Picks follow drag order,
 * so they don't offer Pin. Goals don't repeat.
 */
export function TaskTools({
  task,
  place,
  actions,
  fixed = false,
  narrow = false,
}: {
  task: Task;
  /** "repeating": the Repeating list's rows. */
  place: "pick" | "backlog" | "goal" | "repeating";
  actions: TaskToolActions;
  /** A past day shown: its picks have no tools, and its backlog can't be picked from. */
  fixed?: boolean;
  /** Glance's goals: To backlog goes in the ⋯ menu too, so a title keeps the row's width. */
  narrow?: boolean;
}) {
  const pop = usePopover<HTMLSpanElement>({
    alignEnd: true,
    onOpen: (panel) => panel.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus(),
  });
  const repeat: MenuAction = {
    label: "Repeat",
    icon: <RepeatIcon />,
    onSelect: pop.show,
  };
  const skip: MenuAction = {
    label: "Skip this time",
    icon: <SkipIcon />,
    onSelect: () => actions.skip(task),
  };
  const repeats = task.repeat ? [repeat, skip] : [repeat];
  /** The ⋯ menu with the repeat picker, which opens where the menu was. */
  const repeating = (list: MenuAction[]) => (
    <>
      {/* Where the picker is placed; focus coming back to it goes on to the ⋯ button. */}
      <span
        ref={pop.anchorProps.ref}
        className="repeat-anchor"
        tabIndex={-1}
        onFocus={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.querySelector("button")?.focus();
        }}
      >
        {more([...repeats, ...list])}
      </span>
      <div {...pop.panelProps} role="dialog" aria-label="Repeat" className="menu repeat-picker">
        {pop.open && (
          <RepeatPicker
            repeat={task.repeat ?? null}
            date={task.scheduled_date}
            today={actions.today}
            onSet={(rule, date) => {
              pop.close();
              actions.repeat(task, rule, date);
            }}
          />
        )}
      </div>
    </>
  );
  const pin: MenuAction = {
    label: task.starred ? "Unpin" : "Pin",
    icon: task.starred ? <PinOffIcon /> : <PinIcon />,
    onSelect: () => actions.star(task, !task.starred),
  };
  const remove: MenuAction = {
    label: "Delete",
    icon: <TrashIcon />,
    onSelect: () => actions.remove(task),
  };
  const toBacklog: MenuAction = {
    label: "Move to backlog",
    icon: <UndoIcon />,
    onSelect: () => actions.toBacklog(task),
  };
  const toGoals: MenuAction = {
    label: "Move to Goals",
    icon: <FlagIcon />,
    onSelect: () => actions.toGoals(task),
  };

  if (place === "pick") return fixed ? null : repeating([toBacklog, remove]);
  if (place === "repeating") return repeating([remove]);
  if (place === "goal") {
    if (narrow) return more([toBacklog, pin, remove]);
    return (
      <>
        <Button kind="secondary" size="sm" onClick={() => actions.toBacklog(task)}>
          To backlog
        </Button>
        {more([pin, remove])}
      </>
    );
  }
  return (
    <>
      <IconButton label="Pick" disabled={fixed} onClick={() => actions.pick(task)}>
        <ListPlusIcon />
      </IconButton>
      {repeating(task.repeat ? [pin, remove] : [pin, toGoals, remove])}
    </>
  );
}
