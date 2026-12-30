// Sizes of files and memory, as Settings says them: decimal, as downloads and drives are sold.

const inMB = (bytes: number) => Math.round(bytes / 1e7) * 10;
const inGB = (bytes: number) => Math.round(bytes / 1e8) / 10;
const isLarge = (bytes: number) => inMB(bytes) >= 1000;

/** "750 MB", to the nearest 10, or "1.5 GB". */
export const sizeText = (bytes: number): string =>
  isLarge(bytes) ? `${inGB(bytes)} GB` : `${inMB(bytes)} MB`;

/** "310 of 750 MB": never more than there is. */
export function progressText(done: number, size: number): string {
  const so = isLarge(size) ? Math.floor(done / 1e8) / 10 : Math.floor(done / 1e7) * 10;
  return `${so} of ${sizeText(size)}`;
}
