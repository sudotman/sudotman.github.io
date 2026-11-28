#!/bin/sh
# Fetches the PDF page's two libraries, by exact version, into a folder named
# for each version: pdf-lib (writes PDFs) and pdf.js (draws their pages).
#
#   sh vendor.sh public/vendor      # on a laptop, to try the PDF page locally
#
# The Dockerfile runs this at build time. public/vendor/ is not committed.
set -eu
PDF_LIB=1.17.1
PDFJS=6.5.438
out="${1:-public/vendor}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

cd "$work"
npm pack --silent "pdf-lib@$PDF_LIB" "pdfjs-dist@$PDFJS" >/dev/null
mkdir lib js
tar xzf "pdf-lib-$PDF_LIB.tgz" -C lib
tar xzf "pdfjs-dist-$PDFJS.tgz" -C js
cd - >/dev/null

mkdir -p "$out/pdf-lib-$PDF_LIB" "$out/pdfjs-$PDFJS/wasm" "$out/pdfjs-$PDFJS/standard_fonts"
cp "$work/lib/package/dist/pdf-lib.min.js" "$work/lib/package/LICENSE.md" "$out/pdf-lib-$PDF_LIB/"
# The legacy build, so older phones still draw pages.
cp "$work/js/package/legacy/build/pdf.min.mjs" "$work/js/package/legacy/build/pdf.worker.min.mjs" "$work/js/package/LICENSE" "$out/pdfjs-$PDFJS/"
cp "$work/js/package/wasm/"*.wasm "$work/js/package/wasm/"*_nowasm_fallback.js "$work/js/package/wasm/"LICENSE_* "$out/pdfjs-$PDFJS/wasm/"
cp "$work/js/package/standard_fonts/"* "$out/pdfjs-$PDFJS/standard_fonts/"
echo "vendor: pdf-lib $PDF_LIB, pdf.js $PDFJS -> $out"
