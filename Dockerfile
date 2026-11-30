FROM node:24-bookworm-slim AS web-build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY scripts ./scripts
COPY web ./web
RUN npm run build

FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund \
    && install -d -o node -g node /var/lib/krillgrid
COPY src ./src
COPY puzzles/daily.json ./puzzles/daily.json
COPY --from=web-build /app/dist ./dist
ENV NODE_ENV=production KRILLGRID_DATA_DIR=/var/lib/krillgrid KRILLGRID_HTTP_HOST=0.0.0.0 KRILLGRID_HTTP_PORT=8787
EXPOSE 8787
USER node
CMD ["node", "src/index.js"]
