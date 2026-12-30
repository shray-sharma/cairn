// Key points as an extra (SPEC 4.15): llama.cpp and a small model, downloaded when someone asks for
// them. They need no graphics card.
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { EXE, Extra, unpack, type ExtraOptions, type Part } from "./extra.ts";
import { halfTheProcessor } from "./parakeet.ts";
import { llamaSummarizer, type Summarizer } from "./summary.ts";
import { enqueueGpu } from "./voice.ts";

/**
 * Google's Gemma 4 E4B (Apache 2.0), trained to be kept in 4 bits, as Unsloth publishes it for
 * llama.cpp.
 */
const MODEL: Part = {
  name: "gemma-4-e4b-qat-q4.gguf",
  url: "https://huggingface.co/unsloth/gemma-4-E4B-it-qat-GGUF/resolve/8c5a9e4fd5482e2be20fe0bf013b4c262a8f4265/gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf",
  size: 4_215_695_776,
  sha256: "df0fd4ee07072c607c29a0a1cb4f98918426cca12f45a2776bdd6ee6d09a4de3",
  disk: 4_215_695_776,
};

const LLAMA_BUILD =
  "https://github.com/ggml-org/llama.cpp/releases/download/b13304/llama-b13304-bin";
const LLAMA_WINDOWS = {
  name: "llama-b13304",
  url: `${LLAMA_BUILD}-win-cpu-x64.zip`,
  size: 27_307_322,
  sha256: "8faafd3b3c02daf102bfcfba21714a6299b1d71511fea34f28cf6c262e90dead",
  disk: 52_000_000,
};
const WINDOWS_FILES = [
  "llama-server.exe",
  "llama-server-impl.dll",
  "llama-common.dll",
  "llama.dll",
  "mtmd.dll",
  "ggml.dll",
  "ggml-base.dll",
  "ggml-cpu-*.dll",
  "libomp.dll",
  "LICENSE*",
];
/** The same one for Linux on x64 (deploy/docker). */
const LLAMA_LINUX = {
  name: "llama-b13304-linux",
  url: `${LLAMA_BUILD}-ubuntu-x64.tar.gz`,
  size: 24_341_592,
  sha256: "d7de277f65d7238fd8751d9e784e20a87e6db1b2c89204f0d042378ad310c805",
  disk: 52_000_000,
};
/** Libraries with their links: libllama.so.1 is one to libllama.so.1.1.1. */
const LINUX_FILES = [
  "*/llama-server",
  "*/libllama-server-impl.so",
  "*/libllama-common.so*",
  "*/libllama.so*",
  "*/libmtmd.so*",
  "*/libggml.so*",
  "*/libggml-base.so*",
  "*/libggml-cpu-*.so",
  "*/LICENSE*",
];
/** Microsoft's, which it needs and doesn't bring. Few PCs without games have them. */
const RUNTIME_FILES = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"];

/** Measured with an entry of 4,500 words, half an hour of speech. */
const RAM_BYTES = 3_700_000_000;

export type PointsExtra = {
  extra: Extra;
  /** Only works while it's on. */
  summarize: Summarizer;
};

export function pointsExtra(
  o: Pick<ExtraOptions, "dir" | "log"> & {
    /** Where Microsoft's files are on Windows: they came with the installer, for voice. */
    runtimeDir: string;
    parts?: { model: Part; llama: Part };
  },
): PointsExtra {
  const { model, llama } = o.parts ?? {
    model: MODEL,
    llama:
      process.platform === "win32"
        ? {
            ...LLAMA_WINDOWS,
            unpack: async (archive: string, to: string) => {
              await unpack(archive, to, WINDOWS_FILES);
              for (const file of RUNTIME_FILES) {
                const own = path.join(o.runtimeDir, file);
                // Without one there, Windows has it.
                if (existsSync(own)) copyFileSync(own, path.join(to, file));
              }
            },
          }
        : { ...LLAMA_LINUX, unpack: (archive, to) => unpack(archive, to, LINUX_FILES, 1) },
  };
  const summarizer = (file: (part: string) => string): Summarizer => {
    // Its own faster copy of the model would take twice the RAM.
    const args = ["--no-repack", "-t", String(halfTheProcessor())];
    const bin = path.join(file(llama.name), `llama-server${EXE}`);
    return llamaSummarizer({ bin, model: file(model.name), args })!;
  };
  const extra = new Extra({
    id: "key_points",
    dir: o.dir,
    parts: [llama, model],
    ram: RAM_BYTES,
    log: o.log,
    whenIdle: enqueueGpu,
    test: async (file) => {
      await enqueueGpu(() => summarizer(file)("Walked to the shop. Made soup in the evening."));
    },
  });
  return { extra, summarize: summarizer((part) => extra.path(part)) };
}
