# Use official lightweight Node.js 20 Alpine image
FROM node:20-alpine

# Set working directory inside container
WORKDIR /usr/src/app

# Copy package manifest and install production dependencies
COPY --chown=node:node package*.json ./
RUN npm install --omit=dev

# Copy application source and public web assets
COPY --chown=node:node . .

# Run as non-root user
USER node

# Cloud Run automatically injects the PORT environment variable (default 8080)
ENV PORT=8080
ENV NODE_ENV=production

EXPOSE 8080

# Start unified Express server
CMD ["npm", "start"]
