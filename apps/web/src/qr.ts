// A QR code as one SVG path. Two shapes side by side can show a hairline between them.
import { encode } from "uqr";

/** The empty edge a camera needs around the code, in modules. */
const QUIET = 4;

/** `size` is the whole square's, with the quiet zone, and `path` its dark modules, one unit each. */
export function qrPath(text: string): { size: number; path: string } {
  const { size, data } = encode(text, { ecc: "M", border: QUIET });
  let path = "";
  data.forEach((row, y) => {
    for (let x = 0; x < size; x++) {
      if (!row[x]) continue;
      const from = x;
      while (row[x + 1]) x++;
      path += `M${from} ${y}h${x + 1 - from}v1H${from}z`;
    }
  });
  return { size, path };
}
