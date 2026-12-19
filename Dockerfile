FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY server.mjs ./
COPY src ./src
COPY public ./public
COPY data ./data
COPY scripts/seed.mjs ./scripts/seed.mjs

RUN mkdir -p /data && chown -R node:node /app /data
USER node

ENV HOST=0.0.0.0
ENV PORT=4399
ENV MOZHOU_STORAGE=/data

EXPOSE 4399
VOLUME ["/data"]

CMD ["node", "server.mjs"]
