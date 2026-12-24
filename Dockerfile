# syntax=docker/dockerfile:1
# One image for every server: settings are read when it runs, so none are given here.

FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# `public` is optional: made here so that the copy below always has a source.
RUN npm run build && mkdir -p public

FROM node:22-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
# Keeps the request proxy from being skipped: see the file.
COPY deploy/strip-internal-headers.cjs ./
# The one directory the server writes to. Mount a tmpfs on it when the root is read-only.
RUN mkdir -p .next/cache && chown 10001:10001 .next/cache
# The revision changes with every commit, so it comes last.
ARG REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/fixwell-demo/ops-app" \
      org.opencontainers.image.revision="$REVISION"
USER 10001:10001
EXPOSE 3000
CMD ["node", "--require", "./strip-internal-headers.cjs", "server.js"]
