import { describe, expect, it } from "vitest";
import { DiskEncryption, parseProtection, readEncrypted } from "./disk.ts";

describe("disk encryption", () => {
  it("knows what Windows' numbers mean", () => {
    expect(parseProtection("1\r\n")).toBe(true);
    for (const value of ["0", "2", "3", "4", "5", "8"]) expect(parseProtection(value)).toBe(false);
    for (const value of ["", "6", "7", "11", "on"]) expect(parseProtection(value)).toBeNull();
  });

  it("asks about a drive letter only", async () => {
    const asked: string[] = [];
    const run = (command: string) => {
      asked.push(command);
      return Promise.resolve("1");
    };
    expect(await readEncrypted("D:\\cairn\\data", run)).toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("NameSpace('D:')");
    for (const folder of ["\\\\nas\\data", "/data", "D'x:\\data", "data"]) {
      expect(await readEncrypted(folder, run)).toBeNull();
    }
    expect(asked).toHaveLength(1);
  });

  it("isn't known when it can't be read", async () => {
    expect(await readEncrypted("C:\\data", () => Promise.reject(new Error("no")))).toBeNull();
  });

  it.runIf(process.platform === "win32")(
    "reads it a little after the start, then daily",
    async () => {
      let at = Date.parse("2027-01-11T15:00:00.000Z");
      let asked = 0;
      const run = () => {
        asked += 1;
        return Promise.resolve(asked === 1 ? "1" : "0");
      };
      const disk = new DiskEncryption("C:\\data", { run });
      const tick = async (ms: number) => {
        at += ms;
        await disk.tick(() => new Date(at));
        return [asked, disk.encrypted];
      };
      expect(await tick(0)).toEqual([0, null]);
      expect(await tick(60_000)).toEqual([1, true]);
      expect(await tick(60_000)).toEqual([1, true]);
      expect(await tick(24 * 3600_000)).toEqual([2, false]);
    },
  );

  it("isn't read on other systems", async () => {
    const disk = new DiskEncryption("/data", {
      run: () => Promise.reject(new Error("not used")),
      platform: "linux",
    });
    for (const minute of [0, 1, 2]) await disk.tick(() => new Date(minute * 60_000));
    expect(disk.encrypted).toBeNull();
  });
});
