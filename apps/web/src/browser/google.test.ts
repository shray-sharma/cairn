import { expect, test } from "vitest";
import { answerIn } from "./google.ts";

test.each([
  [" http://127.0.0.1:4180/oauth/google?state=abc&code=4%2F0 ", "?state=abc&code=4%2F0"],
  // Some browsers leave the http:// out of what's copied.
  ["127.0.0.1:4180/oauth/google?error=access_denied&state=abc", "?error=access_denied&state=abc"],
  ["http://127.0.0.1:4180/oauth/google", null],
  ["https://accounts.google.com/signin?state=abc", null],
  ["hello", null],
  ["", null],
])("%s", (address, answer) => {
  expect(answerIn(address)).toBe(answer);
});
