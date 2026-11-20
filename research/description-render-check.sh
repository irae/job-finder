#!/usr/bin/env bash
set -euo pipefail
fixture=$(realpath "$(dirname "$0")/description-render-example.html")
work=$(mktemp -d)
session=description-audit-$$
export JOB_FINDER_DATA_DIR="$work/data"
mkdir "$JOB_FINDER_DATA_DIR"
cd "$work"
cp "$fixture" index.html
python -u - <<'PY' >port 2>server.log &
from http.server import HTTPServer, SimpleHTTPRequestHandler
server = HTTPServer(('127.0.0.1', 0), SimpleHTTPRequestHandler)
print(server.server_port)
server.serve_forever()
PY
server=$!
trap 'playwright-cli -s="$session" close >/dev/null 2>&1 || true; kill "$server" 2>/dev/null || true; rm -rf "$work"' EXIT
for _ in {1..40}; do
    [ -s port ] && break
    sleep 0.1
done
read -r port <port
playwright-cli -s="$session" open "http://127.0.0.1:$port/" >/dev/null
playwright-cli -s="$session" --raw eval "document.querySelector('#posting').innerText" | tee dom.txt
grep -q 'coordinate the weekly training exercise' dom.txt
if grep -Eq 'Search for jobs|Maintain the exhibit' dom.txt; then
    exit 1
fi
playwright-cli -s="$session" screenshot --filename=fixture.png >/dev/null
tesseract fixture.png stdout -l eng 2>/dev/null | tee ocr.txt
grep -q 'Responsibilities: Maintain the exhibit.' ocr.txt
grep -q 'Qualifications: Explain a measurement error.' ocr.txt
