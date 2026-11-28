FROM node:24-alpine
# xz: descomprime los archivos de velas de Dukascopy (LZMA).
RUN apk add --no-cache xz
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
ENV NODE_ENV=production PORT=3100 DB_PATH=/data/senales.db
VOLUME /data
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s CMD wget -q -O- http://127.0.0.1:3100/health || exit 1
USER node
CMD ["node", "src/server.mjs"]
