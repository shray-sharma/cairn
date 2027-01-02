/** Cairn's versions are three numbers; anything else is never newer. */
export function newer(version: string, than: string): boolean {
  const [a, b] = [version, than].map((v) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number));
  if (!a || !b) return false;
  const first = a.findIndex((n, i) => n !== b[i]);
  return first >= 0 && a[first]! > b[first]!;
}
