FROM node:22-alpine

WORKDIR /app

RUN apk add --no-cache su-exec rsvg-convert fontconfig font-noto-cjk \
    && fc-cache -f

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY src ./src
COPY scripts ./scripts
COPY config.example.json ./config.example.json
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

RUN sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
    && chmod +x /usr/local/bin/docker-entrypoint.sh \
    && mkdir -p /data \
    && chown -R node:node /app /data

ENV NODE_ENV=production \
    MANGA_STATE_FILE=/data/manga-notifications.json \
    STEAM_STATE_FILE=/data/steam-monitor.json \
    ONEBOT_HOST=0.0.0.0

EXPOSE 3002
VOLUME ["/data"]

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "src/index.js"]
