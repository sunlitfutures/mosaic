# The page: built from web/ (React + shadcn/ui) with Vite, then served as plain files by src/server.ts.
FROM node:24-alpine AS web
WORKDIR /app
COPY web/package.json web/package-lock.json ./web/
RUN cd web && npm ci --include=dev --ignore-scripts
COPY web ./web
RUN cd web && npm run build

# The API, the page and the command line, on Node.
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY --from=web /app/web/dist ./web/dist
COPY cli ./cli
COPY sql ./sql
COPY scripts/seed-example.ts scripts/admin-account.ts scripts/agent-key.ts ./scripts/
ENV NODE_ENV=production PORT=8080
USER node
EXPOSE 8080
CMD ["node", "src/server.ts"]
