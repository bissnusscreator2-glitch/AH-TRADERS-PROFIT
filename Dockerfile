FROM node:22-bookworm-slim

WORKDIR /app

# Install Bun matching bun.lock package manager while keeping Node 22 for Vite 8 & server.ts
RUN npm install -g bun

ENV NODE_ENV=production \
    PORT=3000 \
    AH_DEPLOYMENT_MODE=PRODUCTION

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build

RUN mkdir -p /app/.data /app/uploads

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.ts"]
