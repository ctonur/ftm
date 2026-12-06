# syntax=docker/dockerfile:1
# Trafik Gözü API – multi-stage image. Build context: repository root
#   docker build -f services/api/Dockerfile -t trafik-gozu/api .
#
# Node 22 LTS (same as the dev/test toolchain; Prisma 7 recommends 22.x).

ARG NODE_IMAGE=docker.io/library/node:22-bookworm-slim

# ---- manifests: everything `npm ci` needs from the monorepo (lockfile + workspace manifests) ----
FROM ${NODE_IMAGE} AS manifests
WORKDIR /repo
ENV CI=true NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false
COPY package.json package-lock.json ./
COPY services/api/package.json services/api/package.json
# Workspace manifests referenced by the root package.json must exist for `npm ci`.
COPY packages/shared-types/package.json packages/shared-types/package.json
COPY packages/validation/package.json packages/validation/package.json
COPY packages/api-client/package.json packages/api-client/package.json
COPY apps/mobile/package.json apps/mobile/package.json

# ---- prod-deps: ONLY production dependencies (this is what ships) ----
# `npm ci --omit=dev` (with or without `--workspace`) still installs jest, @babel, ... because the monorepo lockfile marks
# them `devOptional` (an optional peer of the *mobile* workspace needs them) – ~700 MB of test tooling and scanner findings
# for code that never runs. So the lockfile is re-resolved for the API workspace alone: `npm install --package-lock-only`
# keeps every version already pinned in the lockfile (checked: 0 version differences for 1007 packages), only the
# dev/optional classification changes, and `npm ci --omit=dev` then installs exactly the production closure.
FROM manifests AS prod-deps
RUN node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('package.json','utf8'));p.workspaces=['services/api'];delete p.devDependencies;fs.writeFileSync('package.json',JSON.stringify(p,null,2))" \
 && npm install --package-lock-only --ignore-scripts \
 && npm ci --omit=dev --ignore-scripts \
 && node node_modules/@prisma/engines/scripts/postinstall.js \
 && ls node_modules/@prisma/engines/schema-engine-*

# ---- build: full install (compiler, Prisma client generation) ----
FROM manifests AS build
RUN npm ci --workspace @trafik-gozu/api --include-workspace-root=false --ignore-scripts
COPY services/api services/api
RUN npm run build -w @trafik-gozu/api

# ---- runtime ----
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production PORT=8080
# Hardening of the runtime image (docs/devops/container-security.md):
#  * apply Debian security updates published since the base image was built (the tag moves; image scans flagged libpam/libzstd/zlib),
#  * remove the npm/npx/corepack CLIs – nothing in this image needs them at runtime (migrations call prisma directly), and the
#    vulnerabilities a scan found in the bundled npm (pacote, sigstore, brace-expansion, picomatch, cross-spawn, ip-address)
#    are therefore not present at all.
RUN apt-get update \
 && apt-get -y --no-install-recommends upgrade \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
WORKDIR /app
# Non-root (the image's built-in `node` user, uid 1000).
COPY --from=prod-deps --chown=node:node /repo/node_modules ./node_modules
COPY --from=build --chown=node:node /repo/services/api/package.json ./package.json
COPY --from=build --chown=node:node /repo/services/api/dist ./dist
COPY --from=build --chown=node:node /repo/services/api/prisma ./prisma
COPY --from=build --chown=node:node /repo/services/api/prisma.config.ts ./prisma.config.ts
USER node
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/v1/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]
