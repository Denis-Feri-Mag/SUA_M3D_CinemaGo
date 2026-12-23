# Image for Render (and the local docker-compose.yml in this folder).

# Stage 1: install only the production packages (no dev tools)
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Stage 2: the small image that runs the service
FROM node:22-alpine
ENV NODE_ENV=production
# Render sets its own PORT, 8080 is only the default
ENV PORT=8080
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json openapi.yaml ./
COPY src ./src
COPY static ./static
# Run as the normal "node" user that comes with the image, not as root
USER node
EXPOSE 8080
# For docker compose. Render does not use it, it calls the Health Check Path (/health) itself.
# wget is part of alpine, 127.0.0.1 because localhost can be IPv6
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:${PORT}/health || exit 1
CMD ["node", "src/server.js"]
