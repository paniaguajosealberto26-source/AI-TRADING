FROM node:24-alpine
# su-exec: arrancar como root solo para arreglar el dueño de /data y luego
# correr la app con el usuario sin privilegios «node».
RUN apk add --no-cache su-exec
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY scripts/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN sed -i 's/\r$//' /usr/local/bin/entrypoint.sh && chmod 755 /usr/local/bin/entrypoint.sh \
  && mkdir -p /data && chown node:node /data
ENV NODE_ENV=production PORT=3100 DB_PATH=/data/senales.db
VOLUME /data
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s CMD wget -q -O- http://127.0.0.1:3100/health || exit 1
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["node", "src/server.mjs"]
