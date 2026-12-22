FROM node:24-slim
WORKDIR /app
COPY --chown=10001:10001 . .
RUN groupadd --gid 10001 ndr && useradd --uid 10001 --gid ndr --no-create-home --shell /usr/sbin/nologin ndr \
    && mkdir -p /data && chown 10001:10001 /data
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/data
USER 10001:10001
EXPOSE 3000
VOLUME ["/data"]
CMD ["node", "src/server.js"]
