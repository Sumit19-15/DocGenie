FROM node:22-bookworm-slim AS client-build
WORKDIR /app/client
COPY client/package*.json ./
RUN npm ci --no-audit --no-fund
COPY client/ ./
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production CLIENT_DIST_DIR=/app/public SAMPLE_DATA_DIR=/app/sample-data PORT=5000
COPY server/package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server/src/ src/
COPY sample-data/ sample-data/
COPY --from=client-build /app/client/dist/ public/
RUN mkdir -p /data/pdfs && chown -R node:node /data/pdfs
USER node
EXPOSE 5000
CMD ["node", "src/index.js"]
