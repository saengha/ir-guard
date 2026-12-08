# IR Guard — production image
#   docker build -t ir-guard .
#   docker run -p 4173:4173 ir-guard
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
COPY --from=build /app/dist-cli ./dist-cli
COPY --from=build /app/assets ./assets
EXPOSE 4173
ENV PORT=4173 HOST=0.0.0.0
CMD ["node", "dist-server/main.js"]
