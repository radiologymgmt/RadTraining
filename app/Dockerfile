# Stage 1: Build compiled Tailwind CSS and local Lucide icon bundle
FROM node:20-alpine AS builder

WORKDIR /usr/src/app

COPY package*.json ./
RUN npm install

COPY . .
RUN npm run build:assets && npm prune --omit=dev

# Stage 2: Minimal non-root production runtime image
FROM node:20-alpine

WORKDIR /usr/src/app

COPY --from=builder --chown=node:node /usr/src/app/package*.json ./
COPY --from=builder --chown=node:node /usr/src/app/node_modules ./node_modules
COPY --from=builder --chown=node:node /usr/src/app/server.js ./
COPY --from=builder --chown=node:node /usr/src/app/services ./services
COPY --from=builder --chown=node:node /usr/src/app/public ./public

USER node

ENV PORT=8080
ENV NODE_ENV=production

EXPOSE 8080

CMD ["npm", "start"]
