# Cairn's server for Linux on x64. How to use it: README.md. To build it, from the repo's folder:
#   docker build -t cairn -f deploy/docker/Dockerfile .

FROM node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS build
RUN apt-get update \
  && apt-get install -y --no-install-recommends bzip2 \
  && rm -rf /var/lib/apt/lists/*

# restic for the backups, and whisper.cpp's program for voice: the same versions as in the Windows
# installer (deploy/installer/pack.ts).
ADD --checksum=sha256:0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7 \
  https://github.com/restic/restic/releases/download/v0.20.0/restic_0.20.0_linux_amd64.bz2 /tmp/restic.bz2
ADD --checksum=sha256:a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd \
  https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-ubuntu-x64.tar.gz /tmp/whisper.tar.gz
RUN mkdir -p /cairn/voice \
  && bunzip2 -c /tmp/restic.bz2 > /cairn/restic \
  && chmod 755 /cairn/restic \
  && tar -xzf /tmp/whisper.tar.gz -C /cairn/voice --strip-components 1 --wildcards \
    '*/parakeet-cli' '*/libparakeet.so*' '*/libggml.so*' '*/libggml-base.so*' '*/libggml-cpu-*.so' '*/LICENSE'

WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
# apps/web only for the bundler that Vite brings along.
RUN npm install --global "$(node -p 'require("./package.json").packageManager')" \
  && pnpm install --frozen-lockfile --ignore-scripts
COPY . .
RUN node deploy/docker/pack.ts /cairn \
  && cp deploy/docker/start deploy/docker/as-owner /cairn/ \
  && chmod 755 /cairn/start /cairn/as-owner


FROM node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6
# libgomp and OpenSSL are for voice and key points, xz to unpack what those download.
RUN apt-get update \
  && apt-get install -y --no-install-recommends libgomp1 libssl3t64 xz-utils \
  && rm -rf /var/lib/apt/lists/* /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
    /usr/local/bin/corepack /usr/local/bin/yarn* /opt/yarn* \
  && printf '#!/bin/sh\nexec /cairn/as-owner node /cairn/app/dist/cli.mjs "$@"\n' > /usr/local/bin/cairn \
  && printf '#!/bin/sh\nexec cairn pair\n' > /usr/local/bin/pair \
  && printf '#!/bin/sh\nexec cairn key\n' > /usr/local/bin/key \
  && chmod 755 /usr/local/bin/cairn /usr/local/bin/pair /usr/local/bin/key
COPY --from=build /cairn /cairn

# RESTIC_HOST: see #envFor in apps/server/src/backup.ts. There's no app on this machine, so any
# connected PC may set the server up.
ENV NODE_ENV=production \
  CAIRN_HOST=0.0.0.0 \
  CAIRN_PORT=4180 \
  CAIRN_HOME_PORT=4182 \
  CAIRN_DATA_DIR=/data/people/1 \
  CAIRN_SERVER_DIR=/data/server \
  CAIRN_EXTRAS_DIR=/data/extras \
  CAIRN_BACKUP_DIR=/backups \
  CAIRN_ANY_PC_MANAGES=1 \
  CAIRN_PHONE_APP=/cairn/phone \
  CAIRN_RESTIC_BIN=/cairn/restic \
  RESTIC_HOST=cairn \
  CAIRN_PARAKEET_BIN=/cairn/voice/parakeet-cli

# The source is also what makes the image belong to the repo on GitHub.
LABEL org.opencontainers.image.title="Cairn" \
  org.opencontainers.image.description="Cairn's server. Its app is for Windows and Android" \
  org.opencontainers.image.source="https://github.com/shray-sharma/cairn" \
  org.opencontainers.image.licenses="AGPL-3.0-only"

EXPOSE 4180 4182
HEALTHCHECK --interval=60s --timeout=10s --start-period=60s --start-interval=2s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.CAIRN_PORT}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
WORKDIR /cairn
ENTRYPOINT ["/cairn/start"]
