FROM node:20-alpine AS builder

WORKDIR /app
COPY web/package.json web/package-lock.json ./web/
RUN npm --prefix web ci
COPY web ./web
COPY sdk ./sdk
COPY docs-site ./docs-site
RUN npm --prefix web run build && node sdk/build.mjs && node docs-site/build.mjs

FROM node:20-alpine

WORKDIR /app

COPY package.json ./
COPY src ./src
COPY demo ./demo
COPY mcp ./mcp
COPY --from=builder /app/demo/public ./demo/public

ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0

EXPOSE 8080

CMD ["node", "demo/server.js"]
