import { randomUUID } from "node:crypto";
import type { ChangesResponse } from "@cairn/shared";

/**
 * Counts what devices change, so one can wait for another's change instead of asking often
 * (SPEC 4.9). Kept in memory: after a restart every version reads as changed.
 */
export class Changes {
  readonly #run = randomUUID().slice(0, 8);
  #count = 0;
  /** Each device's last change. */
  readonly #last = new Map<string, number>();
  readonly #waiting = new Set<() => void>();

  add(deviceId: string): void {
    this.#count += 1;
    this.#last.set(deviceId, this.#count);
    for (const check of this.#waiting) check();
  }

  /** Answers once a device other than this one has changed something, or after `ms` without. */
  wait(deviceId: string, since: string, ms: number): Promise<ChangesResponse> {
    const [run, seen] = since.split(".");
    const from = run === this.#run ? Number(seen) : NaN;
    const changed = () =>
      Number.isNaN(from) || [...this.#last].some(([id, n]) => id !== deviceId && n > from);
    return new Promise((resolve) => {
      const answer = () => {
        clearTimeout(timer);
        this.#waiting.delete(check);
        resolve({ version: `${this.#run}.${this.#count}`, changed: changed() });
      };
      const check = () => {
        if (changed()) answer();
      };
      const timer = setTimeout(answer, ms);
      this.#waiting.add(check);
      check();
    });
  }
}
