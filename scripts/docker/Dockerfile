# ==========================================
# TSMusicBot Docker Image
# One-click deployment — all dependencies included
# ==========================================

# --- Stage 1: Build backend + frontend ---
FROM node:22-slim AS builder

# Install build tools for native modules (opus, better-sqlite3)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install backend dependencies
COPY package*.json ./
RUN npm ci

# Install frontend dependencies
COPY web/package*.json ./web/
RUN cd web && npm ci

# Copy source and build
COPY . .
RUN npm run build

# Download standalone yt-dlp binary for the target architecture
RUN npm run setup:ytdlp

# Install production dependencies (with native addons compiled) in the builder
# so we don't need build tools in the production image.
RUN rm -rf node_modules && npm ci --omit=dev && npm cache clean --force
RUN npm run enable:encrypted-voice

# --- Stage 2: Production image ---
FROM node:22-slim

# Install system FFmpeg and CA certs (for yt-dlp HTTPS downloads).
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates ffmpeg && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy built output, yt-dlp binary, and pre-compiled production node_modules from builder
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/web/dist ./web/dist
COPY --from=builder /app/bin ./bin
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/node_modules ./node_modules
# package.json declares a `prestart` preflight, so `npm start` inside the
# container needs this file. The image's own CMD calls node directly and never
# goes through npm, but an interactive `docker exec ... npm start` would
# otherwise die on a missing script rather than starting the bot.
COPY --from=builder /app/scripts/check-native.mjs ./scripts/check-native.mjs
# ...and the module it imports for crash-proof logging.
COPY --from=builder /app/scripts/lib/console-log.mjs ./scripts/lib/console-log.mjs

# Data directory for database, uploads, logs
RUN mkdir -p /app/data
VOLUME ["/app/data"]

ENV NODE_ENV=production
ENV WEB_HOST=0.0.0.0
ENV WEB_PORT=19300

EXPOSE 19300

# Health check
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
    CMD node -e "fetch('http://127.0.0.1:19300/api/health').then(r=>r.ok?process.exit(0):process.exit(1)).catch(()=>process.exit(1))"

CMD ["node", "dist/index.js"]
