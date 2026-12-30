// The time zones Settings offers, by the browser's own list and names.

/** Cities the browser still lists under an older name. */
const RENAMED: Record<string, string> = {
  "Africa/Asmera": "Asmara",
  "America/Coral_Harbour": "Atikokan",
  "America/Godthab": "Nuuk",
  "Asia/Calcutta": "Kolkata",
  "Asia/Katmandu": "Kathmandu",
  "Asia/Rangoon": "Yangon",
  "Asia/Saigon": "Ho Chi Minh City",
  "Atlantic/Faeroe": "Faroe",
  "Europe/Kiev": "Kyiv",
  "Pacific/Enderbury": "Kanton",
  "Pacific/Ponape": "Pohnpei",
  "Pacific/Truk": "Chuuk",
};

/** "Chicago" for `America/Chicago`, "Knox, Indiana" for `America/Indiana/Knox`. */
export function zoneCity(id: string): string {
  const [first = id, ...rest] = id.split("/");
  const parts = rest.length > 0 ? rest.toReversed() : [first];
  return RENAMED[id] ?? parts.join(", ").replaceAll("_", " ");
}

export type Zone = { id: string; city: string; name: string };

let listed: Zone[] | null = null;

/** Every time zone by city, with the name its clocks go by ("Central Time"). */
export function timeZones(): Zone[] {
  listed ??= Intl.supportedValuesOf("timeZone")
    .map((id) => {
      const format = new Intl.DateTimeFormat("en-US", {
        timeZone: id,
        timeZoneName: "longGeneric",
      });
      const name = format.formatToParts().find((p) => p.type === "timeZoneName")?.value ?? "";
      return { id, city: zoneCity(id), name };
    })
    .toSorted((a, b) => a.city.localeCompare(b.city));
  return listed;
}

/** Every time zone as a SearchSelect's options. */
export const zoneOptions = () =>
  timeZones().map((z) => ({ value: z.id, label: z.city, detail: z.name }));

/** This PC's time zone. */
export const localZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Whether clocks in two zones show the same time, now and through the coming year. */
export function sameClock(a: string, b: string, now: Date): boolean {
  const clock = (timeZone: string) => {
    const format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      dateStyle: "short",
      timeStyle: "short",
    });
    // Weekly: summer time can start on different days, never less than a week apart.
    return Array.from({ length: 53 }, (_, week) => format.format(+now + week * 7 * 86_400_000));
  };
  return a === b || clock(a).join() === clock(b).join();
}
