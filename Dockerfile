# One container for Coolify: builds the client, then serves it plus the game server on $PORT.
FROM node:24-slim
WORKDIR /app
# Coolify's health check shells out to curl or wget inside the container; the slim image has neither.
RUN apt-get update && apt-get install -y --no-install-recommends wget && rm -rf /var/lib/apt/lists/*
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/client/package.json apps/client/
COPY apps/server/package.json apps/server/
COPY packages/shared/package.json packages/shared/
COPY packages/damage/package.json packages/damage/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @smashhole/client build
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
HEALTHCHECK CMD node -e "fetch('http://localhost:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "apps/server/src/index.ts"]
