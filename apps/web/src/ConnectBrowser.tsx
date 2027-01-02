// Connecting a browser to the server it opened (SPEC 4.18), in place of the app. A link from the
// server has the code, and connects at once; without one it's typed here.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { codeIn, forgetLink, linkedCode } from "./browser/link.ts";
import { connectProblem, PAIR_COMMAND } from "./Connect.tsx";
import { connectServer } from "./desktop.ts";
import { loadRemoval } from "./pairing.ts";
import { Button, Command, Field, TextInput } from "./ui.tsx";
import { anyUnsent } from "./unsent.ts";

/** Null while it's looked up. */
type Removed = { unsent: boolean } | false | null;

async function wasRemoved(): Promise<Removed> {
  const removal = await loadRemoval();
  return removal ? { unsent: await anyUnsent().catch(() => false) } : false;
}

/** What's wrong, if anything. Every page of Cairn in this browser hears when it's connected. */
const connect = (code: string): Promise<string | null> =>
  connectServer(location.origin, null, code).then(
    () => null,
    (word: unknown) => connectProblem(String(word)),
  );

export function ConnectBrowser() {
  const [linked] = useState(linkedCode);
  const [code, setCode] = useState(linked ?? "");
  const [busy, setBusy] = useState(linked !== null);
  const [problem, setProblem] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Removed>(null);

  useEffect(() => {
    void wasRemoved().then(setRemoved);
  }, []);

  // Once, also when React runs effects twice: the code only works once.
  const sent = useRef(false);
  useEffect(() => {
    if (linked === null || sent.current) return;
    sent.current = true;
    forgetLink();
    void connect(linked).then((wrong) => {
      setBusy(false);
      setProblem(wrong);
    });
  }, [linked]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    void connect(codeIn(code) ?? code.trim()).then((wrong) => {
      setBusy(false);
      setProblem(wrong);
    });
  };

  // With a link there's nothing to do here unless it fails.
  if (removed === null || (linked !== null && busy && problem === null)) return null;
  return (
    <main className="setup">
      <div className="setup-scroll">
        <div className="setup-content appear">
          <header>
            <h1 className="page-title">Connect this browser</h1>
            {removed && (
              <p className="setup-note">
                This browser was removed. Connect it again to use Cairn here.
                {removed.unsent && " What it hasn't sent yet is kept until then."}
              </p>
            )}
          </header>
          <form id="connect" className="card phone-away" onSubmit={submit}>
            <div className="phone-steps">
              <ol>
                <li>
                  On the server, run this. It shows a link.
                  <Command text={PAIR_COMMAND} size="touch" />
                  <p className="hint">
                    Or on a connected PC: Settings &gt; Devices &gt; Add a device
                  </p>
                </li>
                <li>
                  Open the link in this browser, or enter the code.
                  <div className="connect-fields">
                    <Field label="Code">
                      <TextInput
                        touch
                        value={code}
                        onChange={(e) => {
                          setCode(e.target.value);
                          setProblem(null);
                        }}
                        placeholder="XXXX-XXXX-XXXX"
                        autoFocus
                        spellCheck={false}
                        autoCapitalize="characters"
                      />
                    </Field>
                  </div>
                </li>
              </ol>
            </div>
          </form>
          {problem && (
            <div className="card phone-help" role="alert">
              <p className="error">{problem}</p>
            </div>
          )}
        </div>
      </div>
      <footer className="setup-footer">
        <Button
          type="submit"
          form="connect"
          size="touch"
          className="setup-next"
          disabled={busy || !code.trim()}
        >
          {busy ? "Connecting…" : "Connect"}
        </Button>
      </footer>
    </main>
  );
}
