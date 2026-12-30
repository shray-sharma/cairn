// The part of a release (deploy/installer/release.ts) that's about the server's image. GitHub builds
// it, with .github/workflows/image.yml.
import { spawnSync } from "node:child_process";
import { REPOSITORY } from "../installer/updates.ts";

const gh = (args: string[], stdio: "pipe" | "inherit" = "pipe") =>
  spawnSync("gh", [...args, "-R", REPOSITORY], { encoding: "utf8", stdio });

/** Has the image for a draft release built, tried and kept, and waits for that. */
export function buildImage(tag: string): { works: boolean; run: string } {
  const started = gh(["workflow", "run", "image.yml", "-f", `release=${tag}`]);
  const [run, id] = /https:\S+\/actions\/runs\/(\d+)/.exec(started.stdout) ?? [];
  if (!run || !id) {
    console.error(started.stderr);
    return { works: false, run: `https://github.com/${REPOSITORY}/actions/workflows/image.yml` };
  }
  console.log(run);
  // It also ends when the connection does, so what counts is what GitHub says after that.
  gh(["run", "watch", id, "--compact", "--interval", "15"], "inherit");
  const { stdout } = gh(["run", "view", id, "--json", "conclusion", "--jq", ".conclusion"]);
  return { works: stdout.trim() === "success", run };
}

/** Whether anyone can, without signing in. A new image is private until its owner changes that. */
export async function canBeDownloaded(version: string, repository = REPOSITORY): Promise<boolean> {
  const scope = `https://ghcr.io/token?scope=repository:${repository}:pull`;
  const signIn = await fetch(scope);
  if (!signIn.ok) return false;
  const { token } = (await signIn.json()) as { token: string };
  const { ok } = await fetch(`https://ghcr.io/v2/${repository}/manifests/${version}`, {
    method: "HEAD",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept:
        "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
    },
  });
  return ok;
}
