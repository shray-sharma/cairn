// The setup.mjs of "Cairn Try", the installer that try.ts builds for itself.
import path from "node:path";
import { main } from "../../apps/server/src/install/main.ts";
import { processSystem } from "./process-system.ts";

const programData = process.env.CAIRN_TRY_DATA;
if (programData) {
  const sys = processSystem(path.join(programData, "service.json"));
  process.exitCode = await main(sys, process.argv.slice(2), { programData, healthWaitMs: 8000 });
} else {
  console.log("Only try.ts can run this installer.");
  process.exitCode = 2;
}
