FROM node:24.24.0-trixie-slim AS base

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable

WORKDIR /app

# Install dependencies only when needed
FROM base AS pre
RUN npm install -g turbo@^2

# Generate a partial monorepo for a target package
WORKDIR /app
COPY . .
RUN turbo prune worker --docker

FROM base AS deps
ENV NODE_OPTIONS="--max-old-space-size=4096"

WORKDIR /app
COPY --from=pre /app/out/json/ .
# COPY --from=pre /app/.env .env
RUN pnpm install --frozen-lockfile

COPY --from=pre /app/out/full/ .
RUN SKIP_ENV_CHECK=true pnpm turbo run build --filter=worker
# The entrypoint runs with `--enable-source-maps`; full maps cost +511MB heap,
# first-party-only maps +114MB. `turbo prune` omits root scripts; copy it back.
COPY scripts/prune-sourcemaps.mjs scripts/prune-sourcemaps.mjs
RUN node scripts/prune-sourcemaps.mjs apps/worker/dist

FROM base AS release
# License verification keys depend on NODE_ENV; never trust the dev key at runtime.
ENV NODE_ENV=production
# `chromium` runs TikTok personal QR logins (`tca-js` opens TikTok's QR page in
# a headless browser: the login API needs the page's own signatures). Only the
# `low` worker uses it; see docs/tiktok-personal.md.
RUN apt update && \
  apt install -y tini redis ffmpeg && \
  apt install -y --no-install-recommends chromium fonts-liberation && \
  apt-get autoremove -y && \
  apt-get clean && \
  rm -rf /var/lib/apt/lists/*
ENV CHROME_PATH=/usr/bin/chromium
COPY apps/worker/docker/rootfs/ /
COPY LICENSE /app/LICENSE
COPY packages/business/src/enterprise/LICENSE.txt /app/packages/business/src/enterprise/LICENSE.txt

COPY --from=deps /app/apps/worker/dist /app/apps/worker/dist
# The bundle leaves the native `sharp` addon external (tsdown `neverBundle`);
# install it where `dist/*.mjs` resolves it. Keep the version in step with
# `@chatbotx.io/utils`.
# `@ai-sdk/provider-utils` (AI SDK v7) loads `undici` for URL downloads through
# `createRequire(<bundle path>)("undici")`, which the bundler cannot inline, so
# it must sit next to `dist` too. Keep the version equal to the one
# `@ai-sdk/provider-utils` resolves in `pnpm-lock.yaml`
# (`__tests__/docker-runtime-deps.test.ts` fails on drift).
RUN npm install --prefix /app/apps/worker --omit=dev --no-audit --no-fund \
  sharp@0.35.5 undici@7.30.1 && \
  npm cache clean --force
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

ENTRYPOINT ["tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
STOPSIGNAL SIGTERM
# Core queues, schedule, and sequence workers in one process (~500MB). Use
# `worker all` for one process per worker, or `worker <name>` to isolate a queue.
CMD ["worker", "standalone"]
