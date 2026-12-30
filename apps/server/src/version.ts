import root from "../../../package.json" with { type: "json" };

/** Cairn's version. Imported rather than read from disk, so a bundler can build it in. */
export const VERSION: string = root.version;
