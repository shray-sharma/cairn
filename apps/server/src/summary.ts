// Journal summaries (SPEC 4.9e): the key points of an entry's transcript, as short notes, picked
// out by a local model. Each summary starts llama.cpp's server on a loopback port, asks it once and stops it, so
// nothing stays loaded between entries (like parakeet.ts).
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

/** Loading a 17 GB model from disk can take a minute when it isn't cached. */
const LOAD_TIMEOUT_MS = 3 * 60 * 1000;
/** A slow PC reads a 30-minute entry in about five minutes; this only catches a hang. */
const REPLY_TIMEOUT_MS = 20 * 60 * 1000;
/** Shorter entries need no summary: their text is about as short. */
export const SUMMARY_MIN_WORDS = 80;
/** Up to this many words are read in one go, and longer entries in parts of about `PART_WORDS`. */
const WHOLE_WORDS = 800;
const PART_WORDS = 700;
/** How far past its size a part goes to end with a sentence. */
const PART_OVER_WORDS = 100;
/** Key points at most: of an entry read in one go, and of one read in parts. */
const WHOLE_POINTS = 7;
const PARTS_POINTS = 15;
/** Room for a part in a language with long words, or a week's points, and the reply. */
const CONTEXT_TOKENS = 12_288;
/** Seven points of 15 words, also in languages that take more tokens per word. */
const REPLY_TOKENS = 600;

/**
 * Picks out a text's key points: an entry's, or with `prompt` (WEEK_PROMPT) a week's. Injected so
 * tests don't need a model.
 */
export type Summarizer = (text: string, prompt?: string) => Promise<string[]>;

export type LlmConfig = {
  bin: string | undefined;
  model: string | undefined;
  /** More settings for llama-server. */
  args?: string[];
};

export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  return {
    bin: env.CAIRN_LLM_BIN?.trim() || undefined,
    model: env.CAIRN_LLM_MODEL?.trim() || undefined,
  };
}

export const needsSummary = (text: string): boolean =>
  text.split(/\s+/).filter(Boolean).length >= SUMMARY_MIN_WORDS;

const NOTES = [
  "Write each point as a short note with no subject, like 'Worked on the Cairn app most of the day' or 'Plans to cook at home more'.",
  "Start a plan with 'Plans to' or 'Wants to'. Put small plans that belong together into one point.",
  "Never write as them ('I', 'my') or about them ('they', 'the speaker').",
];

/** For an entry, or a part of a long one: `most` points. */
export const entryPrompt = (most: number): string =>
  [
    "You pick out the key points of an entry from someone's journal, for them to read back later.",
    "List the main things they did, how the day went, what helped or was hard, and what they plan or still have to do, with its day or date, in the order they came up.",
    "Cover all of it, also what comes at the end, and leave out what matters least.",
    ...NOTES,
    "Use only what they said. Don't add feelings, advice, judgments or details they didn't say.",
    "Write in the language of the entry.",
    `Up to ${most} points, fewer for a short entry, each under 15 words.`,
    "The entry may come from speech recognition and have misheard words; Cairn is the name of an app they use.",
  ].join(" ");

export const WEEK_PROMPT = [
  "You get the key points of a week of someone's journal, day by day, for them to read back at the end of the week.",
  "Pick out what mattered most across the week: the main things they did, how the week went, and plans or intentions they mentioned.",
  "Merge points that come up more than once.",
  ...NOTES,
  "Use only what's there. Don't add feelings, advice, judgments or details that aren't there.",
  "Write in the language of the points.",
  "Three to six points, each under 15 words.",
].join(" ");

/** The longest a point can be. */
const POINT_CHARS = 160;

/**
 * The reply's shape, enforced by llama.cpp's grammar so the model can only answer this. Without a
 * longest point, a model that has more to say goes on and on in its last one.
 */
const pointsSchema = (most: number) => ({
  type: "object",
  properties: {
    points: {
      type: "array",
      items: { type: "string", maxLength: POINT_CHARS },
      minItems: 1,
      maxItems: most,
    },
  },
  required: ["points"],
});
const Points = z.object({ points: z.array(z.string()) });

const Prompt = z.object({ prompt: z.string() });
const Completion = z.object({ content: z.string() });

/** llama-server.exe and a GGUF model; summaries are off without both. */
export function llamaSummarizer(config: LlmConfig): Summarizer | undefined {
  const { bin, model, args = [] } = config;
  if (!bin || !model) return undefined;
  return async (text, prompt) => {
    const port = await freePort();
    const child = spawn(bin, [...serverArgs(model, port), ...args], {
      cwd: path.dirname(bin),
      stdio: "ignore",
      windowsHide: true,
    });
    let exited: string | null = null;
    child.on("exit", (code) => (exited = `llama-server exited with code ${code}`));
    child.on("error", (err) => (exited = err.message));
    const base = `http://127.0.0.1:${port}`;
    try {
      // Ready once the model is loaded: /health answers 503 until then.
      const deadline = Date.now() + LOAD_TIMEOUT_MS;
      for (;;) {
        if (exited) throw new Error(exited);
        if (Date.now() > deadline) throw new Error("llama-server didn't load the model in time");
        const ok = await fetch(`${base}/health`).then(
          (r) => r.ok,
          () => false,
        );
        if (ok) break;
        await sleep(500);
      }
      const points = prompt
        ? await askForPoints(base, prompt, text, WHOLE_POINTS)
        : await entryPoints((system, part, most) => askForPoints(base, system, part, most), text);
      if (points.length === 0) throw new Error("the model wrote nothing");
      return points;
    } finally {
      child.kill();
    }
  };
}

/**
 * A long entry's points come from each of its parts. Asked for all of it at once, a model uses up
 * its points on the first half.
 */
export async function entryPoints(
  ask: (system: string, part: string, most: number) => Promise<string[]>,
  text: string,
): Promise<string[]> {
  const parts = inParts(text);
  const most =
    parts.length === 1
      ? WHOLE_POINTS
      : Math.max(2, Math.min(5, Math.floor(PARTS_POINTS / parts.length)));
  const points: string[] = [];
  for (const part of parts) points.push(...(await ask(entryPrompt(most), part, most)));
  if (points.length === 0) throw new Error("the model wrote no points");
  // A plan that comes up again is one point.
  return [...new Set(points)];
}

/** Cut after sentences, or after words where there are none. */
export function inParts(text: string): string[] {
  const words = text.match(/\S+\s*/g) ?? [];
  if (words.length <= WHOLE_WORDS) return [text];
  const size = words.length / Math.ceil(words.length / PART_WORDS);
  const parts: string[] = [];
  let part = "";
  for (const [i, word] of words.entries()) {
    part += word;
    const over = i + 1 - size * (parts.length + 1);
    if (over >= PART_OVER_WORDS || (over >= 0 && /[.!?…]["'”’)]*\s*$|\n\s*$/.test(word))) {
      parts.push(part);
      part = "";
    }
  }
  return part ? [...parts, part] : parts;
}

/**
 * Asks a llama-server that's ready. In two steps, so that the reply's shape holds from its first
 * character: in its chat API a small model could still think first, until its reply was cut off.
 */
export async function askForPoints(
  base: string,
  system: string,
  text: string,
  most: number,
): Promise<string[]> {
  const ask = async (route: string, body: object): Promise<unknown> => {
    const res = await fetch(`${base}${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REPLY_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`llama-server answered ${res.status}`);
    return res.json();
  };
  const messages = [
    { role: "system", content: system },
    { role: "user", content: text },
  ];
  const { prompt } = Prompt.parse(await ask("/apply-template", { messages }));
  const { content } = Completion.parse(
    await ask("/completion", {
      prompt,
      temperature: 0.2,
      n_predict: REPLY_TOKENS,
      json_schema: pointsSchema(most),
    }),
  );
  return cleanPoints(Points.parse(JSON.parse(content)).points);
}

/** Loopback only, one request at a time, no web app; thinking off (a summary doesn't need it). */
export function serverArgs(model: string, port: number): string[] {
  return [
    "-m",
    model,
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "-c",
    String(CONTEXT_TOKENS),
    "-np",
    "1",
    "--no-webui",
    "--reasoning",
    "off",
  ];
}

/** A port nothing is listening on, from the system. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });
}

/** One that ran into the longest length stops in the middle: only what it finished saying is kept. */
const finished = (point: string) =>
  point.length < POINT_CHARS ? point : point.replace(/(?:[;,.][^;,.]*|\s+\S*)$/, "");

/** One line each, without the bullets, numbers or end periods a model adds anyway; no blanks. */
export function cleanPoints(points: string[]): string[] {
  return points
    .map((p) =>
      finished(p)
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^(?:[-*•]|\d+[.)])\s*/, "")
        .replace(/\.$/, "")
        .trim(),
    )
    .filter(Boolean);
}
