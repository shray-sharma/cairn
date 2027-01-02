// In a browser, for an address where others on the way could read along (SPEC 4.18): Cairn doesn't
// sign in there, and the browser wouldn't let it use the microphone.
import { Button } from "./ui.tsx";

/** Where the server answers encrypted on the home network (deploy/docker). */
const HOME_PORT = 4182;

export function NotEncrypted() {
  const url = `https://${location.hostname}:${HOME_PORT}`;
  return (
    <main className="setup">
      <div className="setup-scroll">
        <div className="setup-content appear">
          <header>
            <h1 className="page-title">This address isn't encrypted</h1>
            <p className="setup-note">
              Others on the network could read along. Use the encrypted address instead.
            </p>
          </header>
          <div className="card phone-help">
            <p>{url}</p>
            <ul>
              <li>
                The browser shows a warning there first, because your server made its certificate
                itself.
              </li>
              <li>If you gave Cairn a domain or Tailscale, use that address instead.</li>
            </ul>
          </div>
        </div>
      </div>
      <footer className="setup-footer">
        <Button
          size="touch"
          className="setup-next"
          onClick={() => location.assign(`${url}/${location.hash}`)}
        >
          Open it
        </Button>
      </footer>
    </main>
  );
}
