FROM node:22-slim

WORKDIR /app

COPY packages/kg-data ./packages/kg-data
COPY packages/learning-engine ./packages/learning-engine
COPY apps/web ./apps/web

ENV NODE_ENV=production
ENV PORT=4173
ENV HOST=0.0.0.0

EXPOSE 4173

CMD ["node", "apps/web/src/main.mjs"]
