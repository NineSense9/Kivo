# Multi-stage production image for @kivo/cloud (Control Plane + Hosted Web Studio UI)
FROM node:22-alpine AS builder
WORKDIR /app

# Skip Electron binary download when building the headless cloud server
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages ./packages
COPY apps/desktop-pet/package.json apps/desktop-pet/tsconfig.json apps/desktop-pet/vite.config.ts ./apps/desktop-pet/
COPY apps/desktop-pet/web ./apps/desktop-pet/web
COPY apps/desktop-pet/src ./apps/desktop-pet/src

RUN npm ci --ignore-scripts && npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV KIVO_CLOUD_PORT=4730
ENV KIVO_CLOUD_CONFIG=/data/cloud-config.json
ENV KIVO_SERVE_UI=true

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/protocol/package.json ./packages/protocol/package.json
COPY --from=builder /app/packages/protocol/dist ./packages/protocol/dist
COPY --from=builder /app/packages/voice-engine/package.json ./packages/voice-engine/package.json
COPY --from=builder /app/packages/voice-engine/dist ./packages/voice-engine/dist
COPY --from=builder /app/packages/cloud-server/package.json ./packages/cloud-server/package.json
COPY --from=builder /app/packages/cloud-server/dist ./packages/cloud-server/dist
COPY --from=builder /app/apps/desktop-pet/public/index.html ./apps/desktop-pet/public/index.html

RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 4730

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4730/api/health || exit 1

CMD ["node", "packages/cloud-server/dist/src/cli.js"]
