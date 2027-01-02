import { llamaSummarizer, loadLlmConfig } from "./summary.ts";
import { mkdirSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadCertificate } from "./certificate.ts";
import { BackupService } from "./backup.ts";
import { databasePath, loadConfig } from "./config.ts";
import { isAnyCodeOpen } from "./devices.ts";
import { openDatabase } from "./db/client.ts";
import { runMigrations } from "./db/migrate.ts";
import { DiskEncryption } from "./disk.ts";
import { HomePort, serveHomeNetwork } from "./home-network.ts";
import { errorFields, log } from "./log.ts";
import { deleteOldCaptureImages } from "./captures.ts";
import { CALLBACK_PATH, GoogleCalendar } from "./google.ts";
import { saveGoogleClient } from "./google-client.ts";
import { claudeParser } from "./parser.ts";
import { readPhoneApp } from "./phone-app.ts";
import { PhoneLinks } from "./phone-link.ts";
import { phonePageListener } from "./phone-page.ts";
import { recordDayStats } from "./history.ts";
import { startScheduler } from "./scheduler.ts";
import { parakeetTranscriber } from "./parakeet.ts";
import { AUDIO_DIR, deleteExpiredAudio, loadVoiceConfig, oggConverter } from "./voice.ts";
import { voiceExtra } from "./voice-extra.ts";
import { pointsExtra } from "./points-extra.ts";

function main() {
  const config = loadConfig();
  mkdirSync(config.dataDir, { recursive: true });
  mkdirSync(config.serverDir, { recursive: true });

  const conn = openDatabase(databasePath(config));
  const migration = runMigrations(conn, {
    snapshotDir: path.join(config.dataDir, "backups", "pre-migrate"),
  });
  if (migration.pending > 0) {
    log.info("migrations applied", { count: migration.pending, snapshot: migration.snapshot });
  }

  const { dataDir, serverDir } = config;
  const backups = new BackupService({
    conn,
    log,
    dataDir,
    serverDir,
    onlyFolder: config.backupFolder,
  });
  if (backups.status().state === "off") log.warn("backups are not set up");
  const disk = new DiskEncryption(dataDir);

  const google = new GoogleCalendar({
    db: conn.db,
    log,
    client: config.google,
    clientEntered: config.googleEntered,
    saveClient: (entered) => {
      const client = { ...entered, revoke: config.googleRevoke };
      saveGoogleClient(config.googleFile, client);
      return client;
    },
    // Google allows any port on the loopback address for desktop OAuth clients.
    redirectUri: `http://127.0.0.1:${config.port}${CALLBACK_PATH}`,
  });
  if (config.googleProblem) log.warn(`calendar is not set up: ${config.googleProblem}`);

  const parser = config.anthropicApiKey ? claudeParser(config.anthropicApiKey) : undefined;
  if (!parser) log.warn("capture parsing is not set up (ANTHROPIC_API_KEY)");

  const { bin, model, ffmpeg } = loadVoiceConfig();
  const tmpDir = path.join(config.dataDir, AUDIO_DIR, "tmp");
  // Set up on the server itself, or downloaded once someone asks for it.
  const transcribe =
    bin && model
      ? parakeetTranscriber(
          { bin, model, ffmpeg, name: path.basename(model).replace(/^ggml-|\.bin$/g, "") },
          tmpDir,
        )
      : undefined;
  const voice =
    bin && !model
      ? voiceExtra({ bin, tmpDir, dir: path.join(config.extrasDir, "voice"), log })
      : undefined;
  if (!bin) log.info("voice and key points can't be downloaded: CAIRN_PARAKEET_BIN isn't set");
  const summarize = llamaSummarizer(loadLlmConfig());
  const points =
    bin && !summarize
      ? pointsExtra({
          runtimeDir: path.dirname(bin),
          dir: path.join(config.extrasDir, "key-points"),
          log,
        })
      : undefined;
  const { homePort, homeAddress, phoneAppDir, webDir } = config;
  const home: HomePort | undefined =
    homePort === undefined
      ? undefined
      : new HomePort({
          db: conn.db,
          log,
          onDemand: config.homeOnDemand,
          serve: () =>
            serveHomeNetwork({
              fetch: app.fetch,
              port: homePort,
              certificate: loadCertificate(serverDir, new Date()),
              ...(homeAddress && { addresses: () => [homeAddress] }),
              page: phonePageListener({
                isOpen: () =>
                  phoneLinks?.isOpen() ||
                  // In a container, `pair` makes the link, which is another process.
                  (homeAddress !== undefined && isAnyCodeOpen(conn.db, new Date())),
                name: config.name ?? hostname(),
                app: () => readPhoneApp(phoneAppDir),
                inContainer: homeAddress !== undefined,
              }),
              log,
            }),
        });
  const phoneLinks: PhoneLinks | undefined =
    home &&
    new PhoneLinks({
      db: conn.db,
      home,
      ...(homeAddress && { address: () => Promise.resolve(homeAddress) }),
    });
  const app = createApp({
    google,
    parser,
    transcribe,
    toOgg: voice ? undefined : oggConverter(ffmpeg),
    voice,
    summarize,
    points,
    dataDir: config.dataDir,
    db: conn.db,
    log,
    corsOrigins: config.corsOrigins,
    homeNetwork: home && (() => home.info()),
    phoneLinks,
    phoneAppDir,
    webDir,
    name: config.name,
    anyPcManages: config.anyPcManages,
    backups,
    diskEncrypted: () => disk.encrypted,
  });
  const stopScheduler = startScheduler({
    db: conn.db,
    log,
    jobs: [
      { name: "backup", run: backups.tick },
      { name: "disk", run: (clock) => disk.tick(clock) },
      { name: "voice", run: (clock) => voice?.extra.tick(clock) },
      { name: "key points", run: (clock) => points?.extra.tick(clock) },
      {
        name: "calendar",
        run: async (clock) => {
          await google.tick();
          recordDayStats(conn.db, clock());
        },
      },
      {
        name: "audio",
        run: (clock) => {
          const deleted = deleteExpiredAudio(conn.db, config.dataDir, clock());
          if (deleted > 0) log.info("unkept voice clips deleted", { count: deleted });
        },
      },
      {
        name: "capture images",
        run: (clock) => {
          const deleted = deleteOldCaptureImages(conn.db, config.dataDir, clock());
          if (deleted > 0) log.info("old capture images deleted", { count: deleted });
        },
      },
    ],
  });
  const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port }, (info) => {
    log.info("listening", { host: config.host, port: info.port, data_dir: config.dataDir });
  });

  home?.start();

  // Listen failures (e.g. EADDRINUSE) arrive as an 'error' event, not a throw.
  server.on("error", (err) => {
    log.error("server error", { host: config.host, port: config.port, ...errorFields(err) });
    stopScheduler();
    conn.sqlite.close();
    process.exitCode = 1;
    home?.close();
    server.close();
  });

  const exit = () => {
    stopScheduler();
    if (conn.sqlite.open) conn.sqlite.close();
    process.exit(0);
  };
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info("stopping", { signal });
    home?.close();
    server.close(exit);
    // Don't hang on open keep-alive connections.
    setTimeout(exit, 3000).unref();
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGBREAK", () => stop("SIGBREAK"));
}

try {
  main();
} catch (err) {
  log.error("startup failed", errorFields(err));
  process.exitCode = 1;
}
