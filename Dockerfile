FROM node:22-slim AS builder

ARG NPM_REGISTRY=https://registry.npmmirror.com
WORKDIR /app
RUN corepack enable && pnpm config set registry "$NPM_REGISTRY"
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .
RUN npm run build

FROM node:22-slim

WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3001
ENV DATA_DIR=/app/data

# The server runs TypeScript through tsx, so runtime node_modules (installed for
# the target platform in the builder stage) are required.
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server ./server
COPY --from=builder /app/public ./public
# Offline demo mailbox fixtures used by the built-in Demo 1 / Expenses flows.
COPY --from=builder /app/scripts/demo-assets ./scripts/demo-assets
COPY --from=builder /app/scripts/demo-expenses-assets ./scripts/demo-expenses-assets

RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 3001
CMD ["npx", "tsx", "server/index.ts"]
