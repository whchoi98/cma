# CMA Desk web server: the Node.js server and the built browser UI.
#
# The base image is pinned by the digest of its multi-architecture index, so the same
# Dockerfile gives the same base on every build. To move to a newer base, read the digest
# with `docker buildx imagetools inspect public.ecr.aws/docker/library/node:24-bookworm-slim`.
ARG NODE=public.ecr.aws/docker/library/node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8

# Build stage: all dependencies (esbuild is a dev dependency) and the browser UI.
FROM ${NODE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY build-ui.mjs ./
COPY ui ./ui
RUN npm run build

# Run stage: production dependencies, the server files and dist/. Nothing is written at
# run time, so the Pod runs with a read-only root file system.
FROM ${NODE}
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY *.js sample-events.json ./
COPY --from=build /app/dist ./dist
USER 65532:65532
EXPOSE 8080
CMD ["node", "index.js"]
