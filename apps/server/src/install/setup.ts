// The installer runs this with admin rights, with the node.exe it just unpacked:
//   setup.mjs install --program <dir> --slot a|b
//   setup.mjs uninstall --program <dir>
import { main } from "./main.ts";
import { windows } from "./windows.ts";

process.exitCode = await main(windows, process.argv.slice(2));
