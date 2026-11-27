FROM node:22-alpine
# ffmpeg for stickers; Alpine's build includes libwebp and libx264.
RUN apk add --no-cache ffmpeg
WORKDIR /app
COPY *.mjs ./
COPY public ./public
USER node
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "server.mjs"]
