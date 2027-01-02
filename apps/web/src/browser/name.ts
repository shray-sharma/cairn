/** The browser's, by the word in its user agent. Most claim to be Chrome, and Chrome to be Safari. */
const BROWSERS = [
  ["Edg/", "Edge"],
  ["OPR/", "Opera"],
  ["Vivaldi/", "Vivaldi"],
  ["Firefox/", "Firefox"],
  ["Chrome/", "Chrome"],
  ["Safari/", "Safari"],
] as const;

/** Android and ChromeOS say Linux or X11 too. */
const SYSTEMS = [
  ["Android", "Android"],
  ["CrOS", "ChromeOS"],
  ["Windows", "Windows"],
  ["Macintosh", "Mac"],
  ["Linux", "Linux"],
  ["X11", "Linux"],
] as const;

const found = (list: readonly (readonly [string, string])[], userAgent: string) =>
  list.find(([word]) => userAgent.includes(word))?.[1];

/** "Firefox on Linux": what the list of devices calls this browser. */
export function browserName(userAgent: string): string {
  const system = found(SYSTEMS, userAgent);
  return `${found(BROWSERS, userAgent) ?? "Browser"}${system ? ` on ${system}` : ""}`;
}
