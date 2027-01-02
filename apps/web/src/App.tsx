import { useCallback, useEffect, useState } from "react";
import { useBackground } from "./browser/background.ts";
import type { Pairing } from "./pairing.ts";
import { AskToNotify } from "./AskToNotify.tsx";
import { Connect } from "./Connect.tsx";
import { ConnectBrowser } from "./ConnectBrowser.tsx";
import { Alerts } from "./Alerts.tsx";
import { onSettingsPage, type SettingsPage } from "./desktop.ts";
import { usePairing } from "./hooks.ts";
import { InlineCheckin } from "./InlineCheckin.tsx";
import { Panels } from "./Panels.tsx";
import { useServer } from "./server-info.ts";
import { Settings } from "./Settings.tsx";
import { OpenSettings } from "./SettingsLink.tsx";
import { inBrowser } from "./shell.ts";
import { UpdateLine } from "./Updates.tsx";
import { Setup } from "./Setup.tsx";
import { History } from "./History.tsx";
import { Plan } from "./Plan.tsx";
import { PageNav, type Page } from "./PageNav.tsx";

export function App() {
  const { pairing, error } = usePairing();
  const server = useServer(pairing?.device_id);
  useBackground(pairing ?? null);
  if (pairing) {
    // Until it's known, neither: the plan would flash up before the first questions.
    if (!server) return null;
    return <Main key={pairing.device_id} pairing={pairing} isSetUp={server.set_up} />;
  }
  if (pairing === null) return inBrowser ? <ConnectBrowser /> : <Connect />;
  return error ? (
    <main className="app">
      <h1>Cairn</h1>
      <p className="error">{error}</p>
    </main>
  ) : null;
}

/** The app, or a new server's setup until its last page is done. */
function Main({ pairing, isSetUp }: { pairing: Pairing; isSetUp: boolean }) {
  /** The answers were sent from here: the server is set up before the pages are over. */
  const [settingUp, setSettingUp] = useState(false);
  if (isSetUp && !settingUp) return <Pages pairing={pairing} />;
  return (
    <Setup pairing={pairing} onSend={() => setSettingUp(true)} onDone={() => setSettingUp(false)} />
  );
}

function Pages({ pairing }: { pairing: Pairing }) {
  /** Null until it's known whether another window asked for Settings: the plan would flash up. */
  const [page, setPage] = useState<Page | null>(null);
  /** The page of Settings a button asked for; none when Settings is opened by its icon. */
  const [asked, setAsked] = useState<{ page: SettingsPage } | null>(null);
  /** The day History opens on, when one was clicked in the Plan view's past week. */
  const [historyDay, setHistoryDay] = useState<string | undefined>(undefined);
  const openSettings = useCallback((settingsPage: SettingsPage) => {
    setAsked({ page: settingsPage });
    setPage("settings");
  }, []);
  useEffect(
    () =>
      onSettingsPage((settingsPage) => {
        if (settingsPage) openSettings(settingsPage);
        else setPage((current) => current ?? "plan");
      }),
    [openSettings],
  );
  if (page === null) return null;
  const nav = (
    <PageNav
      current={page}
      onPage={(next) => {
        setHistoryDay(undefined);
        setAsked(null);
        setPage(next);
      }}
    />
  );
  return (
    <OpenSettings value={openSettings}>
      <main className="content">
        <UpdateLine pairing={pairing} inSettings={page === "settings"} />
        <Alerts pairing={pairing} />
        {inBrowser && page !== "settings" && <AskToNotify />}
        <InlineCheckin />
        {page === "plan" ? (
          <div key="plan" className="appear">
            <Plan
              pairing={pairing}
              nav={nav}
              onHistory={(date) => {
                setHistoryDay(date);
                setPage("history");
              }}
            />
          </div>
        ) : page === "history" ? (
          <div key="history" className="appear">
            <History
              pairing={pairing}
              nav={nav}
              onBack={() => setPage("plan")}
              openDay={historyDay}
            />
          </div>
        ) : (
          <div key="settings" className="appear">
            <Settings pairing={pairing} nav={nav} asked={asked} onBack={() => setPage("plan")} />
          </div>
        )}
      </main>
      {inBrowser && <Panels />}
    </OpenSettings>
  );
}
