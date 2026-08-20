FROM node:20-alpine

WORKDIR /app

# Install build tools for better-sqlite3 native addon
RUN apk add --no-cache python3 make g++

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

# Create upload and data dirs (volume-mounted in compose)
RUN mkdir -p /uploads /data

EXPOSE 3001

USER node

CMD ["node", "index.js"]
