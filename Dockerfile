FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY scripts ./scripts
COPY config.example.json ./config.example.json

RUN mkdir -p /data && chown -R node:node /app /data

ENV NODE_ENV=production \
    MANGA_STATE_FILE=/data/manga-notifications.json \
    ONEBOT_HOST=0.0.0.0

USER node

EXPOSE 3002
VOLUME ["/data"]

CMD ["node", "src/index.js"]
