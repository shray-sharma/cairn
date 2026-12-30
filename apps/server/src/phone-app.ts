import { createReadStream, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { z } from "zod";
import { PhoneApp } from "@cairn/shared";

export const APK_TYPE = "application/vnd.android.package-archive";

/** app.json, next to cairn.apk. */
const About = PhoneApp.omit({ size: true }).extend({
  /** Android's name for the app. It goes into the page's link, so nothing else gets through. */
  id: z.string().regex(/^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/),
});

export type PhoneAppFile = z.infer<typeof About> & { size: number; file: string };

/** The Android app in a folder; null without one, or if it can't be read. Read each time: it's updated. */
export function readPhoneApp(folder: string | undefined): PhoneAppFile | null {
  if (!folder) return null;
  try {
    const about = About.parse(JSON.parse(readFileSync(path.join(folder, "app.json"), "utf8")));
    const file = path.join(folder, "cairn.apk");
    const stat = statSync(file);
    return stat.isFile() && stat.size > 0 ? { ...about, size: stat.size, file } : null;
  } catch {
    return null;
  }
}

export const phoneAppPayload = (app: PhoneAppFile | null): PhoneApp | null =>
  app && { version_code: app.version_code, version: app.version, size: app.size };

export const apkHeaders = (app: PhoneAppFile): Record<string, string> => ({
  "Content-Type": APK_TYPE,
  "Content-Length": String(app.size),
  "Content-Disposition": 'attachment; filename="Cairn.apk"',
  "Cache-Control": "no-store",
});

/** The file as it's read, for a Response. It ends where `size` says, as the headers do. */
export const apkStream = (app: PhoneAppFile): ReadableStream =>
  Readable.toWeb(createReadStream(app.file, { end: app.size - 1 })) as ReadableStream;
