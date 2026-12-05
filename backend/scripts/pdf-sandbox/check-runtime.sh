#!/bin/sh
set -eu

image=${1:?Usage: check-runtime.sh <local-image>}
launcher=/usr/local/bin/pliegos-pdf-sandbox

docker run --rm --user node "$image" "$launcher" check 128 5000
docker run --rm --user node "$image" "$launcher" version 128 5000
docker run --rm --user node "$image" "$launcher" ocr-version 128 5000
