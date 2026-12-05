#!/bin/sh
set -eu

case "${1:-}:${2:-}" in
  node:dist/src/main.js|node:dist/src/worker.js)
    launcher=/usr/local/bin/pliegos-pdf-sandbox
    memory=${DOCUMENT_PDF_MEMORY_MB:-128}
    "$launcher" check "$memory" 5000
    "$launcher" version "$memory" 5000 >/dev/null 2>&1 || {
      echo 'pdf-sandbox: cannot start Poppler' >&2
      exit 70
    }
    "$launcher" ocr-version "$memory" 5000 >/dev/null 2>&1 || {
      echo 'pdf-sandbox: cannot start Tesseract' >&2
      exit 70
    }
    ;;
esac

exec "$@"
