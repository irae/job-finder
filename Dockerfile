FROM node:26-trixie-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:26-trixie-slim
ENV NODE_ENV=production \
    JOB_FINDER_HOST=0.0.0.0 \
    JOB_FINDER_PORT=3000 \
    JOB_FINDER_DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/ui/dist ./ui/dist
COPY package.json ./
COPY src ./src
COPY migrations ./migrations
COPY samples/judgment/jobs.json ./samples/judgment/jobs.json
COPY skills/job-finder-apply ./skills/job-finder-apply
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["node", "src/main.ts"]
