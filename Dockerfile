# The browse page: the read-only API and the page, on Node with no build step.
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY public ./public
COPY cli ./cli
COPY sql ./sql
COPY scripts/seed-example.ts scripts/admin-account.ts scripts/agent-key.ts ./scripts/
ENV NODE_ENV=production PORT=8080
USER node
EXPOSE 8080
CMD ["node", "src/server.ts"]
