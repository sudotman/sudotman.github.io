# The PDF page's libraries, fetched by exact version from npm rather than kept
# in the repository. vendor.sh does the same on a laptop.
FROM node:22-alpine AS vendor
WORKDIR /v
COPY vendor.sh ./
RUN sh vendor.sh /v/out

FROM node:22-alpine
# ffmpeg for stickers (Alpine's build includes libwebp and libx264);
# ghostscript, qpdf and ocrmypdf + tesseract (english, hindi, page turning) for PDFs.
RUN apk add --no-cache ffmpeg ghostscript qpdf ocrmypdf unpaper pngquant jbig2enc \
      tesseract-ocr tesseract-ocr-data-eng tesseract-ocr-data-hin tesseract-ocr-data-osd
WORKDIR /app
COPY *.mjs ./
COPY public ./public
COPY --from=vendor /v/out ./public/vendor
USER node
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "server.mjs"]
