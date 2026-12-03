# One container for Coolify: builds the client, then serves it plus the game server on $PORT.
FROM node:24-slim
# Coolify's health check shells out to curl or wget; the slim image ships neither.
RUN apt-get update && apt-get install -y --no-install-recommends wget && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/client/package.json apps/client/
COPY apps/server/package.json apps/server/
COPY packages/shared/package.json packages/shared/
COPY packages/damage/package.json packages/damage/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @smashhole/client build
# Published cars live here; mount the persistent volume at /data/cars and set CARS_DIR=/data/cars.
RUN mkdir -p /data/cars
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
# start-period: the first check waits for the server to boot instead of failing a deploy that is merely slow to start.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD wget -qO- "http://localhost:$PORT/healthz" || exit 1
# A redeploy sends SIGTERM to PID 1 (node, via the exec-form CMD): rooms close, clients reconnect to the new container.
STOPSIGNAL SIGTERM
CMD ["node", "apps/server/src/index.ts"]
