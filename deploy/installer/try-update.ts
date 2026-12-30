// Gives an installed Cairn Test its next version, from this PC: `node deploy/installer/try-update.ts`
// after `pnpm installer --test --as <a higher version>`. Ctrl+C ends it.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { root } from "./pack.ts";
import { TEST_PORT } from "./updates.ts";

const folder = path.join(root, "dist", "installer", "test");

createServer((req, res) => {
  const name = path.basename(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
  const file = path.join(folder, name);
  const found = /^(latest\.json|Cairn-Test-[\d.]+\.exe)$/.test(name) && existsSync(file);
  console.log(`${found ? 200 : 404} ${name}`);
  if (!found) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "Content-Length": statSync(file).size });
  createReadStream(file).pipe(res);
}).listen(TEST_PORT, "127.0.0.1", () => {
  console.log(`Cairn Test finds its updates at http://127.0.0.1:${TEST_PORT}`);
});
