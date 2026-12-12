FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/relay-server/package.json apps/relay-server/
COPY apps/web/package.json apps/web/

RUN npm ci --workspace=@stellar-mesh/protocol --workspace=@stellar-mesh/relay-server

COPY packages/protocol packages/protocol
COPY apps/relay-server apps/relay-server

RUN npm run build -w packages/protocol && npm run build -w apps/relay-server

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/protocol/package.json ./packages/protocol/
COPY --from=builder /app/packages/protocol/dist ./packages/protocol/dist
COPY --from=builder /app/apps/relay-server/package.json ./apps/relay-server/
COPY --from=builder /app/apps/relay-server/dist ./apps/relay-server/dist

USER node
EXPOSE 4000
CMD ["node", "apps/relay-server/dist/index.js"]
