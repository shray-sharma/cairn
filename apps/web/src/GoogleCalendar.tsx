// Connecting Google Calendar, and what shows of it once it is. The setup's page and Settings show
// the same card. Google sends the browser back to this PC: its own server is there, or Cairn passes
// it on to one on another machine.
import {
  CalendarClient,
  type CalendarChanges,
  type CalendarSource,
  type CalendarStatus,
} from "@cairn/shared";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  ApiError,
  connectCalendar,
  disconnectCalendar,
  getCalendar,
  patchCalendar,
  putCalendarClient,
} from "./api.ts";
import { announceDataChanged, openGoogleClientHelp, openSignIn, waitForGoogle } from "./desktop.ts";
import { useSaved } from "./hooks.ts";
import type { Pairing } from "./pairing.ts";
import { useCanManage, useServer } from "./server-info.ts";
import { googlePort, onServersMachine, passOn } from "./browser/google.ts";
import { inBrowser, serverIsHere } from "./shell.ts";
import { SettingsGroup, SettingsRow, StatusHead } from "./settings-ui.tsx";
import {
  Button,
  CalendarIcon,
  CheckIcon,
  Checkbox,
  Chip,
  Field,
  TextInput,
  WarningIcon,
} from "./ui.tsx";

const SIGN_IN_POLL_MS = 2000;
/** As long as the server takes the sign-in. */
const SIGN_IN_WAIT_MS = 10 * 60 * 1000;

/** Why the last sign-in changed nothing. */
const PROBLEMS: Record<NonNullable<CalendarStatus["sign_in_problem"]>, string> = {
  cancelled: "The sign-in was cancelled",
  missing_permission: "Google needs both boxes ticked. Connect again.",
  failed: "Google sign-in failed. Try again.",
};

/** The status without how an earlier sign-in ended. */
const fresh = (status: CalendarStatus): CalendarStatus => ({
  ...status,
  sign_in_problem: undefined,
});

export function useGoogleCalendar(pairing: Pairing) {
  const { value: status, error, change, answered, refresh } = useSaved(pairing, getCalendar);
  const server = useServer(pairing.device_id);
  const onThisPc = serverIsHere(pairing.server_url);
  const manages = useCanManage(pairing);
  /** The browser is open at Google. */
  const [waiting, setWaiting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const signedIn = status !== null && status.connected && !status.needs_reauth;
  if (waiting && (signedIn || status?.sign_in_problem)) setWaiting(false);

  // While the browser is open, check until the server has heard from Google.
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(refresh, SIGN_IN_POLL_MS);
    const stop = setTimeout(() => setWaiting(false), SIGN_IN_WAIT_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [waiting, refresh]);

  // Connected while this is open: from now on there are events, in this window and the others.
  const before = useRef<boolean | null>(null);
  useEffect(() => {
    if (status === null) return;
    if (before.current === false && signedIn) {
      void announceDataChanged();
    }
    before.current = signedIn;
  }, [status, signedIn]);

  /** Starts a sign-in, or another one: each has a link of its own. */
  const connect = async () => {
    try {
      const { auth_url } = await connectCalendar(
        pairing,
        inBrowser ? googlePort() : onThisPc ? undefined : await waitForGoogle(),
      );
      await openSignIn(auth_url);
      answered(fresh);
      setStartError(null);
      setWaiting(true);
    } catch (err) {
      setWaiting(false);
      setStartError(
        err instanceof ApiError && err.status === 0
          ? "Can't reach the server"
          : "Couldn't open Google's sign-in",
      );
    }
  };

  /** With the address of the page that Google couldn't open. Resolves to what's wrong, or null. */
  const finish = async (address: string): Promise<string | null> => {
    const problem = await passOn(address);
    if (!problem) refresh();
    return problem;
  };

  /** Resolves to what's wrong, or null. */
  const enterClient = async (client: CalendarClient): Promise<string | null> => {
    try {
      const saved = await putCalendarClient(pairing, client);
      answered(() => saved);
      setWaiting(false);
      setStartError(null);
      // The other windows ask the server again what it has.
      void announceDataChanged();
      return null;
    } catch (err) {
      return err instanceof ApiError && err.status === 0
        ? "Can't reach the server"
        : "Couldn't save the client";
    }
  };

  const disconnect = () =>
    change(
      (s) => ({ ...s, connected: false, needs_reauth: false, calendars: [] }),
      async () => {
        const saved = await disconnectCalendar(pairing);
        return () => saved;
      },
      "Couldn't disconnect",
    );

  const save = (id: string, changes: CalendarChanges) =>
    change(
      (s) => ({
        ...s,
        calendars: s.calendars.map((c) => (c.id === id ? { ...c, ...changes } : c)),
      }),
      async () => {
        const saved = await patchCalendar(pairing, id, changes);
        return () => saved;
      },
    );

  return {
    status,
    error,
    signedIn,
    waiting,
    /** Null while there's nothing to say about it: a new one is on its way. */
    problem: waiting
      ? null
      : (startError ?? (status?.sign_in_problem ? PROBLEMS[status.sign_in_problem] : null)),
    /** It can be connected here. */
    manages,
    /** The server is this PC. */
    onThisPc,
    /** The server's name, for another PC. */
    server: server?.name || "the server's PC",
    connect: () => void connect(),
    /** Only in a browser on another machine than the server. */
    finish: inBrowser && !onServersMachine() ? finish : null,
    enterClient,
    disconnect,
    save,
  };
}

type Google = ReturnType<typeof useGoogleCalendar>;

/** `size` is the buttons'. */
export function GoogleCalendar({ google, size }: { google: Google; size: "md" | "touch" }) {
  const { status, error, signedIn, manages } = google;
  /** Entering another client, in place of what Google will show. */
  const [changing, setChanging] = useState(false);
  if (!status) return error ? <p className="error">{error}</p> : null;
  const listed = signedIn && status.calendars.length > 0;
  const entering = manages && !signedIn && (!status.configured || changing);
  return (
    <>
      <SettingsGroup label="Google Calendar" error={listed ? null : error}>
        <GoogleHead google={google} status={status} size={size} />
        {entering ? (
          <GoogleClientForm
            size={size}
            onSave={google.enterClient}
            onDone={() => setChanging(false)}
            onCancel={status.configured ? () => setChanging(false) : undefined}
          />
        ) : (
          status.configured &&
          !signedIn &&
          manages && <WhatGoogleShows onThisPc={google.onThisPc} />
        )}
        {google.finish && google.waiting && <FinishGoogle size={size} onFinish={google.finish} />}
        {status.client_entered && !signedIn && manages && !changing && (
          <SettingsRow label="Google client" detail="Your own">
            <Button kind="quiet" size={size} onClick={() => setChanging(true)}>
              Change
            </Button>
          </SettingsRow>
        )}
      </SettingsGroup>
      {listed && (
        <SettingsGroup
          title="Show events from"
          note="Hide work hides the calendars marked Work."
          error={error}
        >
          <ul className="plain-list">
            {status.calendars.map((c) => (
              <CalendarRow
                key={c.id}
                calendar={c}
                onSave={(changes) => google.save(c.id, changes)}
              />
            ))}
          </ul>
        </SettingsGroup>
      )}
    </>
  );
}

/** How the connection stands, and the one thing to do about it. */
function GoogleHead({
  google,
  status,
  size,
}: {
  google: Google;
  status: CalendarStatus;
  size: "md" | "touch";
}) {
  const { signedIn, waiting, manages, problem } = google;
  /** Disconnect takes every event out of Cairn, so it asks first. */
  const [asking, setAsking] = useState(false);
  if (asking && !signedIn) setAsking(false);

  const account = status.calendars.find((c) => c.primary)?.name;
  const expired = status.connected && status.needs_reauth;
  const state = asking ? (
    <span className="status-question">Disconnect Google Calendar?</span>
  ) : signedIn ? (
    account ? (
      `Connected as ${account}`
    ) : (
      "Connected"
    )
  ) : waiting ? (
    `Finish signing in in ${inBrowser ? "the other tab" : "your browser"}.`
  ) : expired ? (
    <span className="error">Google sign-in expired</span>
  ) : status.configured ? (
    "Not connected"
  ) : manages ? (
    "Not set up"
  ) : (
    "Not set up on the server"
  );

  return (
    <StatusHead
      muted
      icon={<CalendarIcon />}
      name="Google Calendar"
      state={
        <div aria-live="polite">
          <p>{state}</p>
          {!signedIn && manages && problem && <p className="error">{problem}</p>}
          {!signedIn && !manages && status.configured && (
            <p>Connect it in Cairn on {google.server}.</p>
          )}
        </div>
      }
    >
      {signedIn ? (
        asking ? (
          <span className="row appear">
            <Button
              kind="secondary"
              size={size}
              onClick={() => {
                setAsking(false);
                google.disconnect();
              }}
            >
              Yes
            </Button>
            {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the button that asked is gone */}
            <Button kind="quiet" size={size} autoFocus onClick={() => setAsking(false)}>
              No
            </Button>
          </span>
        ) : (
          <Button kind="quiet" size={size} onClick={() => setAsking(true)}>
            Disconnect
          </Button>
        )
      ) : (
        manages &&
        status.configured && (
          <Button kind={waiting ? "secondary" : "primary"} size={size} onClick={google.connect}>
            {waiting ? "Open again" : expired ? "Reconnect" : "Connect"}
          </Button>
        )
      )}
    </StatusHead>
  );
}

/** For a server that came without a Google client, or to change the one that was entered. */
function GoogleClientForm({
  size,
  onSave,
  onDone,
  onCancel,
}: {
  size: "md" | "touch";
  onSave: (client: CalendarClient) => Promise<string | null>;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const client = CalendarClient.safeParse({ client_id: id, client_secret: secret });
    if (!client.success) {
      setError("A client ID ends in .apps.googleusercontent.com");
      return;
    }
    setBusy(true);
    const problem = await onSave(client.data);
    setBusy(false);
    setError(problem);
    if (!problem) onDone();
  };
  return (
    <form className="google-client" onSubmit={(e) => void save(e)}>
      <p>Cairn signs in to Google with a client of your own. Making one is free.</p>
      <Field label="Client ID">
        <TextInput value={id} onChange={(e) => setId(e.target.value)} spellCheck={false} />
      </Field>
      <Field label="Client secret">
        <TextInput
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
      </Field>
      {error && <p className="error">{error}</p>}
      <div className="google-client-actions">
        <Button
          kind="quiet"
          size={size}
          className="google-client-help"
          onClick={() => void openGoogleClientHelp()}
        >
          How to get one
        </Button>
        {onCancel && (
          <Button kind="quiet" size={size} onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button
          kind="primary"
          size={size}
          type="submit"
          disabled={busy || !id.trim() || !secret.trim()}
        >
          Save
        </Button>
      </div>
    </form>
  );
}

/** Google sends the browser to its own machine, where nothing answers: this takes it the rest of the way. */
function FinishGoogle({
  size,
  onFinish,
}: {
  size: "md" | "touch";
  onFinish: (address: string) => Promise<string | null>;
}) {
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finish = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(await onFinish(address));
    setBusy(false);
  };
  return (
    <form className="google-client" onSubmit={(e) => void finish(e)}>
      <p>At the end, a page opens that can't load. Copy its address and paste it here.</p>
      <Field label="Address">
        <TextInput
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setError(null);
          }}
          placeholder={`http://127.0.0.1:${googlePort()}/…`}
          spellCheck={false}
          autoComplete="off"
        />
      </Field>
      {error && <p className="error">{error}</p>}
      <div className="google-client-actions is-end">
        <Button kind="primary" size={size} type="submit" disabled={busy || !address.trim()}>
          Finish
        </Button>
      </div>
    </form>
  );
}

/**
 * What to choose at Google, before the browser opens: its warning would stop most people. The
 * pictures are only to look at; the captions say the same.
 */
function WhatGoogleShows({ onThisPc }: { onThisPc: boolean }) {
  return (
    <div className="google-help">
      <p>Google shows a warning first, because it hasn't verified Cairn.</p>
      <ol className="google-steps">
        <GoogleStep caption="Choose Advanced.">
          <span className="google-title">
            <WarningIcon />
            <Bar title width={74} />
          </span>
          <Bar width="100%" />
          <Bar width="70%" />
          <span className="google-choice">Advanced</span>
        </GoogleStep>
        <GoogleStep caption="Go on to Cairn.">
          <Bar width="100%" />
          <Bar width="88%" />
          <Bar width="94%" />
          <span className="google-choice">Go to Cairn (unsafe)</span>
        </GoogleStep>
        {/* There are none if Cairn had access before, as when the sign-in has expired. */}
        <GoogleStep caption="Tick all boxes shown.">
          <Bar title width={84} />
          <span className="google-choice is-boxes">
            <TickedBox width={92} />
            <TickedBox width={72} />
          </span>
        </GoogleStep>
      </ol>
      <p className="hint">
        The sign-in stays between {onThisPc ? "this PC" : "your server"} and Google.
      </p>
    </div>
  );
}

function GoogleStep({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <li>
      <div className="google-page" aria-hidden="true">
        {children}
      </div>
      <span className="google-caption">{caption}</span>
    </li>
  );
}

/** A line of text on Google's page. */
const Bar = ({ width, title = false }: { width: number | string; title?: boolean }) => (
  <span className={title ? "google-bar is-title" : "google-bar"} style={{ width }} />
);

const TickedBox = ({ width }: { width: number }) => (
  <span className="google-box">
    <span className="google-tick">
      <CheckIcon />
    </span>
    <Bar width={width} />
  </span>
);

function CalendarRow({
  calendar: { name, busy_only, selected, work },
  onSave,
}: {
  calendar: CalendarSource;
  onSave: (changes: CalendarChanges) => void;
}) {
  return (
    <SettingsRow
      as="li"
      label={
        <Checkbox
          checked={selected}
          onChange={(next) => onSave({ selected: next })}
          label={
            <>
              {name}
              {busy_only && <span className="hint">Busy times only</span>}
            </>
          }
        />
      }
    >
      {selected && <Chip label="Work" on={work} onToggle={(next) => onSave({ work: next })} />}
    </SettingsRow>
  );
}
