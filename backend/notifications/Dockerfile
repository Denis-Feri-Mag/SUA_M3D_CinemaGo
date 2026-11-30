# Small alpine image, Node 22
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8080

# Only the production packages (no dev tools). Copied first so Docker can cache this step.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY openapi.yaml ./

# Run as the normal "node" user that comes with the image, not as root
USER node
EXPOSE 8080

# wget is part of alpine, 127.0.0.1 because localhost can be IPv6
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8080/health || exit 1

CMD ["node", "src/server.js"]
