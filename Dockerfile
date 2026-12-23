FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
ARG NEXT_PUBLIC_APP_URL=http://localhost:3100
# Where the browser finds Inngest's dev server for live status
ARG NEXT_PUBLIC_INNGEST_DEV=http://localhost:8288
ENV NEXT_PUBLIC_APP_URL=$NEXT_PUBLIC_APP_URL NEXT_PUBLIC_INNGEST_DEV=$NEXT_PUBLIC_INNGEST_DEV
ENV BUILD_STANDALONE=1 NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# Applies database migrations, then exits. Installs only the Prisma CLI, in the locked version.
FROM node:22-bookworm-slim AS migrate
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package-lock.json /tmp/
RUN node -e 'const p = require("/tmp/package-lock.json").packages; for (const n of ["prisma", "dotenv"]) console.log(n + "@" + p["node_modules/" + n].version)' \
  | xargs npm install --no-audit --no-fund
COPY prisma ./prisma
COPY prisma.config.ts ./
CMD ["npx", "prisma", "migrate", "deploy"]

FROM node:22-bookworm-slim AS app
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
CMD ["node", "server.js"]
