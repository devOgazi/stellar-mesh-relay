FROM node:22-alpine AS builder
WORKDIR /app

ARG VITE_RELAY_URL=http://localhost:4000
ENV VITE_RELAY_URL=$VITE_RELAY_URL

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/relay-server/package.json apps/relay-server/
COPY apps/web/package.json apps/web/

RUN npm ci --workspace=@stellar-mesh/protocol --workspace=@stellar-mesh/web

COPY packages/protocol packages/protocol
COPY apps/web apps/web

RUN npm run build -w packages/protocol && npm run build -w apps/web

FROM nginx:alpine AS runner
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
