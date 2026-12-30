/**
 * Online matches, which can't be paused, by program file. Break reminders wait for these until the
 * game's own switch says otherwise (SPEC 4.6). The server goes by it for a game nobody has chosen
 * for, and the desktop's offer to add a game starts from it.
 */
const MATCH_GAMES = new Set([
  "league of legends.exe",
  "leagueclient.exe",
  "leagueclientux.exe",
  "cs2.exe",
  "csgo.exe",
  "valorant-win64-shipping.exe",
  "dota2.exe",
  "deadlock.exe",
  "overwatch.exe",
  "marvel-win64-shipping.exe",
  "r5apex.exe",
  "r5apex_dx12.exe",
  "rainbowsix.exe",
  "rainbowsix_vulkan.exe",
  "rocketleague.exe",
  "fortniteclient-win64-shipping.exe",
  "tslgame.exe",
]);

/** Whether break reminders come up while a game is played, until that's chosen. */
export const startsWithBreaks = (programs: string[]): boolean =>
  !programs.some((p) => MATCH_GAMES.has(p.toLowerCase()));
