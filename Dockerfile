# The UI is built once, so its build tools stay out of the final image.
FROM node:24-alpine AS ui
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --no-audit --no-fund
COPY LICENSE NOTICE ./
COPY ui ui
COPY lab lab
RUN npm run build

# The server only needs Node.
FROM node:24-alpine
WORKDIR /app
COPY package.json LICENSE NOTICE ./
COPY server server
COPY examples/dataset.mjs examples/dataset.mjs
COPY --from=ui /app/dist dist
RUN mkdir /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=5601 DATA_FILE=/data/arena.db
VOLUME /data
EXPOSE 5601
HEALTHCHECK CMD wget -q -O /dev/null http://127.0.0.1:$PORT/healthz || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.ts"]
