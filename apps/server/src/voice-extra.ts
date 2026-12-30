// Voice as an extra (SPEC 4.15): Parakeet's model and ffmpeg, downloaded when someone asks for
// voice. The program that runs the model came with the installer, or is in the Docker image.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXE, Extra, unpack, type ExtraOptions, type Part } from "./extra.ts";
import { parakeetTranscriber, type Parakeet } from "./parakeet.ts";
import { enqueueGpu, oggConverter, type ToOgg, type Transcriber } from "./voice.ts";
import { SAMPLES_PER_S, wavFile } from "./wav.ts";

/** NVIDIA's Parakeet TDT 0.6B v3 (CC BY 4.0), as whisper.cpp's authors publish it for their program. */
const MODEL: Part = {
  name: "parakeet-tdt-0.6b-v3-q8_0.bin",
  url: "https://huggingface.co/ggml-org/parakeet-GGUF/resolve/35156454d1a39de06863303dd209fd2bed6ee079/ggml-parakeet-tdt-0.6b-v3-q8_0.bin",
  size: 668_757_119,
  sha256: "4d64e9e96c2792186d072fde0034df0ad670cf680a2f53069052ead827fd600e",
  disk: 668_757_119,
};

const FFMPEG_BUILD =
  "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/ffmpeg-n8.1.3-1018-g945159fc5b";

/**
 * ffmpeg 8.1.3 (LGPL). Its authors keep the last build of a month for two years, so this one is
 * there until November 2028: take a newer one before that (deploy/installer/README.md).
 */
const FFMPEG_WINDOWS: Part = {
  name: "ffmpeg-8.1.3-1018",
  url: `${FFMPEG_BUILD}-win64-lgpl-shared-8.1.zip`,
  size: 81_589_449,
  sha256: "ee25bbe9f737686b2184ff119cada3f3db3371e73d9a5839c63feaee84537d4e",
  disk: 168_000_000,
  unpack: (archive, to) =>
    unpack(archive, to, ["*/LICENSE.txt", "*/bin/ffmpeg.exe", "*/bin/*.dll"], 1),
};
/** The same one for Linux on x64 (deploy/docker), as a single file. */
const FFMPEG_LINUX: Part = {
  name: "ffmpeg-8.1.3-1018-linux",
  url: `${FFMPEG_BUILD}-linux64-lgpl-8.1.tar.xz`,
  size: 56_481_012,
  sha256: "254dbd9798cfd2248168239121a3385f06c6d41919051ebe11a5317c2ac2af5e",
  disk: 142_400_000,
  unpack: (archive, to) => unpack(archive, to, ["*/LICENSE.txt", "*/bin/ffmpeg"], 1),
};
const FFMPEG = process.platform === "win32" ? FFMPEG_WINDOWS : FFMPEG_LINUX;

/** Measured with entries of any length: they're read in pieces. */
const RAM_BYTES = 1_500_000_000;

export type VoiceExtra = {
  extra: Extra;
  /** Both only work while it's on. */
  transcribe: Transcriber;
  toOgg: ToOgg;
};

export function voiceExtra(
  o: Pick<ExtraOptions, "dir" | "log"> & {
    /** parakeet-cli */
    bin: string;
    tmpDir: string;
    parts?: { model: Part; ffmpeg: Part };
  },
): VoiceExtra {
  const { model, ffmpeg } = o.parts ?? { model: MODEL, ffmpeg: FFMPEG };
  const programs = (file: (part: string) => string): Parakeet => ({
    bin: o.bin,
    model: file(model.name),
    ffmpeg: path.join(file(ffmpeg.name), "bin", `ffmpeg${EXE}`),
    name: "parakeet-tdt-0.6b-v3",
  });
  const extra = new Extra({
    id: "voice",
    dir: o.dir,
    parts: [ffmpeg, model],
    ram: RAM_BYTES,
    log: o.log,
    whenIdle: enqueueGpu,
    test: async (file) => {
      const dir = mkdtempSync(path.join(tmpdir(), "cairn-voice-"));
      try {
        // A hum, which is loud enough to be read and has no words.
        const hum = Buffer.alloc(2 * SAMPLES_PER_S);
        for (let i = 0; i < SAMPLES_PER_S; i++) {
          hum.writeInt16LE(
            Math.round(6000 * Math.sin((2 * Math.PI * 220 * i) / SAMPLES_PER_S)),
            2 * i,
          );
        }
        const clip = path.join(dir, "hum.wav");
        writeFileSync(clip, wavFile(hum));
        await enqueueGpu(() => parakeetTranscriber(programs(file), dir)(clip));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  });
  const now = programs((part) => extra.path(part));
  return {
    extra,
    transcribe: parakeetTranscriber(now, o.tmpDir),
    toOgg: oggConverter(now.ffmpeg),
  };
}
