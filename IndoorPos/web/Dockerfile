# IndoorPos web i Docker: så skal Node og npm ikke installeres på computeren.
# Start med "docker compose up" i denne mappe (se compose.yaml og README.md).
# Koderne (include/secrets.h) kommer IKKE med i imaget: mappen include monteres, når containeren starter.
FROM node:22-alpine

WORKDIR /app/web
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js ./
COPY public ./public

# data/ monteres udefra. Mappen laves her, så brugeren "node" også kan skrive uden en montering.
RUN mkdir -p data /app/include && chown node:node data
USER node

ENV HOST=0.0.0.0
EXPOSE 8080
CMD ["node", "server.js"]
