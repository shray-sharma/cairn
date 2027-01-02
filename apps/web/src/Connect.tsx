// Connecting this PC to a server on another machine (SPEC 4.13), in the main window in place of the
// app. The installer connects a server on this PC by itself.
import { useEffect, useState, type FormEvent } from "react";
import { connectServer, serverOnThisPc } from "./desktop.ts";
import { loadRemoval } from "./pairing.ts";
import {
  addressToType,
  atHome,
  firewallHint,
  readLink,
  serverUrlOf,
  viaTailscale,
} from "./server-url.ts";
import { Button, Command, Field, TextInput } from "./ui.tsx";
import { anyUnsent } from "./unsent.ts";

export const PAIR_COMMAND = "docker exec cairn pair";

/** What to look at when nothing answers at `url`. */
function causes(url: string): string[] {
  if (atHome(url)) {
    return [
      "This PC has to be on the same network as the server.",
      firewallHint(url),
      "If a VPN is on, allow local network (LAN) access in its settings.",
    ];
  }
  return viaTailscale(url) ? ["Tailscale has to be turned on, here and on the server."] : [];
}

type Problem = { text: string; causes: string[] };

const PROBLEMS: Partial<Record<string, string>> = {
  unreachable: "Can't reach the server",
  short_code: "The code has three parts, like XXXX-XXXX-XXXX",
  invalid_code: "Code not accepted. It may be used or expired.",
  too_many_attempts: "Too many attempts. Try again in 10 minutes.",
};

/** By the shell's word for it, or the server's. */
export const connectProblem = (word: string): string =>
  PROBLEMS[word] ?? `Couldn't connect: ${word}`;

function problemOf(word: string, url: string, address: string): Problem {
  if (word === "unreachable") return { text: `Can't reach ${address}`, causes: causes(url) };
  const text =
    word === "wrong_certificate"
      ? `Check the code. It isn't from the server at ${address}.`
      : connectProblem(word);
  return { text, causes: [] };
}

type Known = {
  /** This PC was removed from the server at `address`; `unsent`: something waits to be sent. */
  removed: { address: string; unsent: boolean } | null;
  /** There's a server on this PC, which the installer connects. */
  own: boolean;
};

async function look(): Promise<Known> {
  const [removal, unsent, server] = await Promise.all([
    loadRemoval().catch(() => null),
    anyUnsent().catch(() => false),
    serverOnThisPc().catch(() => false),
  ]);
  const address = removal && addressToType(removal.server_url);
  return {
    removed: removal && { address: address ?? "", unsent: removal.unsent || unsent },
    // Not for a PC that another server removed.
    own: server && (removal === null || address === null),
  };
}

/** The shell tells every window once this PC is connected. */
export function Connect() {
  const [known, setKnown] = useState<Known | null>(null);
  useEffect(() => void look().then(setKnown), []);
  return known && <Page known={known} />;
}

function Page({ known: { removed, own } }: { known: Known }) {
  const [address, setAddress] = useState(removed?.address ?? "");
  const [code, setCode] = useState("");
  /** The link that was pasted, for as long as both fields are still from it. */
  const [link, setLink] = useState<ReturnType<typeof readLink>>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);

  const type = (text: string, set: (text: string) => void) => {
    const pasted = readLink(text);
    if (pasted) {
      setLink(pasted);
      setAddress(pasted.address);
      setCode(pasted.code);
    } else {
      setLink(null);
      set(text);
    }
    setProblem(null);
  };

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const url = serverUrlOf(address);
    if (url === null) {
      setProblem({ text: "Check the address", causes: [] });
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await connectServer(url, link?.certificate ?? null, code.trim());
    } catch (err) {
      setProblem(problemOf(String(err), url, address.trim()));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="setup">
      <div className="setup-scroll">
        <div className="setup-content appear">
          <header>
            <h1 className="page-title">Connect to your server</h1>
            {removed && (
              <p className="setup-note">
                This PC was removed. Connect it again to use Cairn here.
                {removed.unsent && " What it hasn't sent yet is kept until then."}
              </p>
            )}
            {own && (
              <p className="setup-note">
                There's a server on this PC. Run the installer again to connect to it.
              </p>
            )}
          </header>
          <form id="connect" className="card phone-away" onSubmit={(e) => void connect(e)}>
            <div className="phone-steps">
              <ol>
                <li>
                  On the server, run this. It shows a link.
                  <Command text={PAIR_COMMAND} size="touch" />
                  <p className="hint">
                    Is the server a Windows PC? Open Cairn there, go to Settings &gt; Devices and
                    choose Add a device.
                  </p>
                </li>
                <li>
                  Paste the link here, or enter the address and the code.
                  <div className="connect-fields">
                    <Field label="Address">
                      <TextInput
                        touch
                        value={address}
                        onChange={(e) => type(e.target.value, setAddress)}
                        placeholder="192.168.1.50"
                        autoFocus={!removed?.address}
                        spellCheck={false}
                      />
                    </Field>
                    <Field label="Code">
                      <TextInput
                        touch
                        value={code}
                        onChange={(e) => type(e.target.value, setCode)}
                        placeholder="XXXX-XXXX-XXXX"
                        autoFocus={Boolean(removed?.address)}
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
              <p className="error">{problem.text}</p>
              {problem.causes.length > 0 && (
                <ul>
                  {problem.causes.map((cause) => (
                    <li key={cause}>{cause}</li>
                  ))}
                </ul>
              )}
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
          disabled={busy || !address.trim() || !code.trim()}
        >
          {busy ? "Connecting…" : "Connect"}
        </Button>
      </footer>
    </main>
  );
}
