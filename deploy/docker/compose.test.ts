import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { root } from "../installer/pack.ts";
import { REPOSITORY } from "../installer/updates.ts";

const read = (file: string) => readFileSync(path.join(root, file), "utf8");

// When this fails, it's a new major version, which nobody's server gets by itself: whoever has
// compose.yaml already has to choose it. Settings > Server then needs other words than "run this".
it("compose.yaml follows this major version", () => {
  const { version } = JSON.parse(read("package.json")) as { version: string };
  const [major] = version.split(".");
  expect(read("deploy/docker/compose.yaml")).toContain(
    `image: ghcr.io/${REPOSITORY}:\${CAIRN_VERSION:-${major}}`,
  );
});

it("the command to update is the same everywhere", () => {
  const command = /UPDATE_COMMAND = "(.+)"/.exec(read("apps/web/src/ServerSettings.tsx"))?.[1];
  expect(command).toBeTruthy();
  for (const file of ["README.md", "compose.yaml"]) {
    expect(read(`deploy/docker/${file}`)).toContain(command);
  }
});
