// The licence texts of everything in the installer, or in the server's image, in one file.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { root } from "./pack.ts";

type Part = { name: string; licence: string; texts: string[] };

/** The MIT licence, for what comes as a program without its text. */
const mit = (copyright: string) => `MIT License

${copyright}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const WINSW = mit(
  "Copyright (c) 2008-2020 Kohsuke Kawaguchi, Sun Microsystems, Inc., CloudBees, Inc., Oleg Nenashev and other contributors",
);
const WHISPER = mit("Copyright (c) 2023-2026 The ggml authors");

/** voice-extra.ts and points-extra.ts have where they come from. */
const DOWNLOADED = [
  "Parakeet TDT 0.6B v3 by NVIDIA, https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3, under CC BY 4.0, https://creativecommons.org/licenses/by/4.0/. Converted for whisper.cpp and reduced to 8 bits by the ggml authors.",
  "FFmpeg 8.1.3, https://ffmpeg.org, under the LGPL 3.0, whose text comes with it. Its source and how it was built: https://github.com/FFmpeg-Builds/FFmpeg-Builds, build 2026-11-30.",
  "llama.cpp b13304, https://github.com/ggml-org/llama.cpp, under the MIT licence, whose text is here for whisper.cpp, by the same authors. It comes with LLVM's OpenMP library, https://openmp.llvm.org, under the Apache License 2.0 with LLVM exceptions.",
  "Gemma 4 E4B by Google DeepMind, https://ai.google.dev/gemma, under the Apache License 2.0, https://www.apache.org/licenses/LICENSE-2.0. Reduced to 4 bits by Unsloth, https://huggingface.co/unsloth/gemma-4-E4B-it-qat-GGUF.",
];

const RESTIC = `BSD 2-Clause License

Copyright (c) 2014, Alexander Neumann <alexander@bumpern.de>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

* Redistributions of source code must retain the above copyright notice, this
  list of conditions and the following disclaimer.

* Redistributions in binary form must reproduce the above copyright notice,
  this list of conditions and the following disclaimer in the documentation
  and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.`;

/** Next to node.exe, and where Node's own image has it. */
const NODE_LICENSE = [
  path.join(path.dirname(process.execPath), "LICENSE"),
  path.join(path.dirname(process.execPath), "..", "LICENSE"),
];

const read = (file: string) => readFileSync(file, "utf8").replaceAll("\r\n", "\n").trim();

function licenceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .filter(({ name }) => /^(un)?(licen[cs]e|copying|copyright|notice)/i.test(name))
    .filter(({ name }) => !/\.(html|spdx)$/i.test(name))
    .map((entry) => read(path.join(entry.parentPath, entry.name)));
}

type Manifest = {
  name: string;
  version: string;
  license?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

/** Where pnpm put a dependency of the package in `dir`. Null for an optional one that isn't there. */
function dependencyDir(dir: string, name: string): string | null {
  for (let at = dir; at !== path.dirname(at); at = path.dirname(at)) {
    const found = path.join(at, "node_modules", name);
    if (existsSync(found)) return realpathSync(found);
  }
  return null;
}

/** Everything an app of ours depends on, and what that depends on in turn. */
function npmParts(apps: string[]): Part[] {
  const seen = new Map<string, Part | null>();
  const visit = (dir: string) => {
    if (seen.has(dir)) return;
    const own = !dir.includes("node_modules");
    const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as Manifest;
    const { name, version, license = "unknown" } = pkg;
    seen.set(
      dir,
      own ? null : { name: `${name} ${version}`, licence: license, texts: licenceFiles(dir) },
    );
    const next = { ...pkg.peerDependencies, ...pkg.optionalDependencies, ...pkg.dependencies };
    for (const dependency of Object.keys(next)) {
      // Types leave nothing in a bundle.
      if (dependency.startsWith("@types/")) continue;
      const found = dependencyDir(dir, dependency);
      if (found) visit(found);
    }
  };
  for (const app of apps) visit(path.join(root, app));
  return [...seen.values()].filter((part) => part !== null);
}

type Metadata = {
  packages: {
    id: string;
    name: string;
    version: string;
    license: string | null;
    manifest_path: string;
  }[];
  resolve: {
    root: string;
    nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[];
  };
};

/** The crates in the desktop app; not the ones that only build it. */
function crateParts(): Part[] {
  const json = execFileSync(
    "cargo",
    [
      "metadata",
      "--format-version=1",
      "--locked",
      "--filter-platform=x86_64-pc-windows-msvc",
      `--manifest-path=${path.join(root, "apps/desktop/src-tauri/Cargo.toml")}`,
    ],
    { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] },
  );
  const { packages, resolve } = JSON.parse(json) as Metadata;
  const nodes = new Map(resolve.nodes.map((node) => [node.id, node]));
  const wanted = new Set<string>();
  const visit = (id: string) => {
    if (wanted.has(id)) return;
    wanted.add(id);
    for (const { pkg, dep_kinds } of nodes.get(id)?.deps ?? []) {
      if (dep_kinds.some(({ kind }) => kind === null)) visit(pkg);
    }
  };
  visit(resolve.root);
  wanted.delete(resolve.root);
  return packages
    .filter(({ id }) => wanted.has(id))
    .map(({ name, version, license, manifest_path }) => ({
      name: `${name} ${version}`,
      licence: license ?? "unknown",
      texts: licenceFiles(path.dirname(manifest_path)),
    }));
}

/** Rust's own library is in the app too. Its texts are part of some toolchain installs only. */
function rustPart(): Part {
  const sysroot = execFileSync("rustc", ["--print", "sysroot"], { encoding: "utf8" }).trim();
  const texts = ["MIT.txt", "Apache-2.0.txt"]
    .map((name) => path.join(sysroot, "share", "doc", "rust", "licenses", name))
    .filter((file) => existsSync(file))
    .map(read);
  return { name: "Rust standard library", licence: "MIT OR Apache-2.0", texts };
}

const ownPart = (): Part => ({
  name: "Cairn itself",
  licence: "AGPL-3.0-only",
  texts: [read(path.join(root, "LICENSE"))],
});

const lucidePart = (): Part => ({
  name: "Lucide (the icons)",
  licence: "ISC AND MIT",
  texts: [read(path.join(root, "licenses/Lucide.txt"))],
});

/** What the server is made of, wherever it runs. */
const serverParts = (): Part[] => [
  {
    name: `Node.js ${process.versions.node}`,
    licence: "MIT",
    texts: [read(NODE_LICENSE.find((file) => existsSync(file)) ?? NODE_LICENSE[0]!)],
  },
  { name: "restic 0.20.0", licence: "BSD-2-Clause", texts: [RESTIC] },
  { name: "whisper.cpp b5907", licence: "MIT", texts: [WHISPER] },
];

const androidPart = (apache: string[]): Part => ({
  name: "AndroidX, Jetpack Compose, Kotlin, OkHttp and Okio (the Android app)",
  licence: "Apache-2.0",
  texts: apache,
});

type Licenses = { text: string; missing: string[] };

/** For the installer: the whole text, and the names of the parts that came without a licence file. */
export function licenses(): Licenses {
  const nsis = path.join(process.env.LOCALAPPDATA ?? "", "tauri", "NSIS-3.13", "COPYING");
  const rust = rustPart();
  const parts: Part[] = [
    ownPart(),
    ...serverParts(),
    { name: "WinSW 2.12.0", licence: "MIT", texts: [WINSW] },
    {
      name: "NSIS 3.13 (the installer)",
      licence: "zlib",
      texts: existsSync(nsis) ? [read(nsis)] : [],
    },
    { name: "nsis_tauri_utils 0.6.1 (the installer)", licence: "MIT OR Apache-2.0", texts: [] },
    {
      name: "Tauri's script for NSIS (the installer)",
      licence: "MIT OR Apache-2.0",
      texts: [read(path.join(root, "licenses/Tauri.txt"))],
    },
    lucidePart(),
    // Inter is one of these: @fontsource-variable/inter.
    ...npmParts(["apps/server", "apps/web"]),
    rust,
    androidPart(rust.texts.filter((text) => text.includes("Apache License"))),
    ...crateParts(),
  ];
  return inOneFile(
    parts,
    "The Microsoft Visual C++ Runtime is Microsoft's, and comes along under the terms of Visual Studio.",
    "the installer",
  );
}

/** The same for the server's image (deploy/docker), while it's built there. */
export function imageLicenses(withPhoneApp: boolean): Licenses {
  const parts = [
    ownPart(),
    ...serverParts(),
    lucidePart(),
    // Inter for the pages is one of these.
    ...npmParts(["apps/server", "apps/web"]),
  ];
  if (withPhoneApp) {
    parts.push(androidPart([read("/usr/share/common-licenses/Apache-2.0")]), {
      name: "Inter (the Android app)",
      licence: "OFL-1.1",
      texts: [read(path.join(root, "apps/android/licenses/Inter-OFL.txt"))],
    });
  }
  return inOneFile(
    parts,
    "The rest of the image is Debian's. The licences of its parts are in /usr/share/doc.",
    "the image",
  );
}

function inOneFile(parts: Part[], alsoIn: string, thing: string): Licenses {
  // Many parts share the very same text. It's here once, below all their names.
  const byText = new Map<string, string[]>();
  for (const part of parts) {
    for (const text of part.texts) {
      byText.set(text, [...(byText.get(text) ?? []), `${part.name} (${part.licence})`]);
    }
  }
  const missing = parts.filter((part) => part.texts.length === 0);
  const line = "=".repeat(80);
  const notInIt = `${line}\n${alsoIn}\n\nThese aren't in ${thing}. Cairn downloads them when voice is turned on:\n${line}\n`;
  const text = [
    "Cairn's own license comes first, then those of the software it contains. Each text applies to the parts named above it.",
    ...[...byText].map(([body, names]) => `${line}\n${names.join("\n")}\n${line}\n\n${body}`),
    `${line}\nThese parts came without a licence file. The licence is the one they name.\n${line}\n`,
    missing.map((part) => `${part.name}: ${part.licence}`).join("\n"),
    notInIt,
    DOWNLOADED.join("\n"),
  ].join("\n\n");
  return { text: `${text}\n`, missing: missing.map((part) => part.name) };
}
