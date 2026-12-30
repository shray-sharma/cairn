const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

export const escapeXml = (value: string): string => value.replace(/[&<>"']/g, (c) => ENTITIES[c]!);

export type ServiceXml = {
  id: string;
  name: string;
  executable: string;
  script: string;
  workingDirectory: string;
  env: Record<string, string>;
  logs: string;
};

/**
 * The WinSW 2.12 config of the server. How the service starts, as whom, and what happens after a
 * crash isn't in here: WinSW only reads that when it installs a service, and windows.ts does it.
 */
export function serviceXml(o: ServiceXml): string {
  const env = Object.entries(o.env).map(
    ([name, value]) => `  <env name="${escapeXml(name)}" value="${escapeXml(value)}" />`,
  );
  return [
    "<service>",
    `  <id>${escapeXml(o.id)}</id>`,
    `  <name>${escapeXml(o.name)}</name>`,
    `  <description>${escapeXml(DESCRIPTION)}</description>`,
    `  <executable>${escapeXml(o.executable)}</executable>`,
    `  <arguments>${escapeXml(`"${o.script}"`)}</arguments>`,
    `  <workingdirectory>${escapeXml(o.workingDirectory)}</workingdirectory>`,
    ...env,
    "  <!-- Never competes with games. -->",
    "  <priority>BelowNormal</priority>",
    "  <!-- WinSW sends Ctrl+C; the server closes the database and exits. -->",
    "  <stoptimeout>10 sec</stoptimeout>",
    `  <logpath>${escapeXml(o.logs)}</logpath>`,
    '  <log mode="roll-by-size">',
    "    <sizeThreshold>10240</sizeThreshold>",
    "    <keepFiles>8</keepFiles>",
    "  </log>",
    "</service>",
    "",
  ].join("\n");
}

export const DESCRIPTION = "Keeps Cairn's data on this PC and answers the Cairn app.";
