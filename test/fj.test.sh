#!/usr/bin/env bash
set -euo pipefail

fj_script=$(cd "$(dirname "$0")/../scripts" && pwd)/fj
tmp=$(mktemp -d)
server_pid=""
cleanup() {
  if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT

export HOME="$tmp/home" GIT_CONFIG_NOSYSTEM=1 FORGEJO_TOKEN=test-token FORGEJO_CLI_KEYS="$tmp/keys.json"
mkdir -p "$HOME/.config/job-finder"
printf '!https?://github\\.com/example-user\\b\n\\bexample-user\\b\nsecret-token\n' > "$HOME/.config/job-finder/denylist"

req_log="$tmp/requests.jsonl"
port_file="$tmp/port"
node - "$port_file" "$req_log" <<'EOF' &
import fs from 'node:fs';
import http from 'node:http';

const [portFile, logFile] = process.argv.slice(2);
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    fs.appendFileSync(logFile, JSON.stringify({ method: req.method, url: req.url, body }) + '\n');
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/v1/user') {
      res.end(JSON.stringify({ login: 'example-user' }));
      return;
    }
    if (req.method === 'POST' && req.url.endsWith('/issues')) {
      const parsed = JSON.parse(body);
      res.statusCode = 201;
      res.end(JSON.stringify({
        number: 50,
        title: parsed.title,
        state: 'open',
        milestone: null,
        labels: [],
        html_url: 'http://127.0.0.1/example-user/demo/issues/50',
      }));
      return;
    }
    if (req.method === 'POST' && req.url.endsWith('/dependencies')) {
      res.statusCode = 201;
      res.end(JSON.stringify({ number: 10 }));
      return;
    }
    if (req.method === 'PATCH' && /\/issues\/\d+$/.test(req.url)) {
      const parsed = JSON.parse(body);
      res.end(JSON.stringify({
        number: 10,
        state: parsed.state ?? 'open',
        labels: [],
        assignees: (parsed.assignees ?? []).map(login => ({ login })),
        html_url: 'http://127.0.0.1/example-user/demo/issues/10',
      }));
      return;
    }
    if (req.method === 'POST' && req.url.endsWith('/comments')) {
      res.statusCode = 201;
      res.end(JSON.stringify({ id: 1 }));
      return;
    }
    res.statusCode = 200;
    res.end('[]');
  });
});
server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(portFile, String(server.address().port));
});
EOF
server_pid=$!

for _ in $(seq 1 50); do
  [ -s "$port_file" ] && break
  sleep 0.05
done
port=$(cat "$port_file")

repo="$tmp/repo"
git init -q -b main "$repo"
git -C "$repo" remote add origin "http://127.0.0.1:$port/example-user/demo.git"
git -C "$repo" config tracker.denylist "$HOME/.config/job-finder/denylist"

run_fj() {
  (cd "$repo" && bash "$fj_script" "$@")
}

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

run_fj api PATCH /issues/10 '{"body":"Clean update"}' >/dev/null || fail "clean PATCH via api failed"

before=$(wc -l < "$req_log")
set +e
run_fj api PATCH /issues/10 '{"body":"contains secret-token"}' 2>"$tmp/err"
ec=$?
set -e
[ "$ec" -eq 2 ] || fail "denied PATCH expected exit 2, got $ec"
grep -q 'denylist rejected payload' "$tmp/err" || fail "missing denylist error on denied PATCH"
[ "$(wc -l < "$req_log")" -eq "$before" ] || fail "denied PATCH still sent HTTP request"

run_fj api PATCH /issues/10 '{"body":"see https://github.com/example-user/repo"}' >/dev/null || fail "allowlisted URL failed"

before=$(wc -l < "$req_log")
set +e
run_fj api PATCH /issues/10 '{"body":"https://github.com/example-user/repo and example-user"}' 2>/dev/null
ec=$?
set -e
[ "$ec" -eq 2 ] || fail "mixed allowlist + denied token expected exit 2, got $ec"
[ "$(wc -l < "$req_log")" -eq "$before" ] || fail "mixed payload still sent HTTP request"

out=$(run_fj create "New ticket" --body "Clean body" --blocked-by 10) || fail "create --blocked-by failed when owner is in denylist"
[ "$(jq -r '.number' <<<"$out")" = "50" ] || fail "unexpected create output: $out"
grep -q '/issues/50/dependencies' "$req_log" || fail "dependency POST was not sent"

set +e
run_fj create "Leaks owner" --body "mentions example-user" 2>/dev/null
ec=$?
set -e
[ "$ec" -eq 2 ] || fail "create with denied body expected exit 2, got $ec"

claim_out=$(run_fj claim 10) || fail "claim failed when login is in denylist"
[ "$(jq -r '.assignees[0]' <<<"$claim_out")" = "example-user" ] || fail "unexpected claim output: $claim_out"

close_out=$(run_fj close 10 --comment "Clean closing note") || fail "close with clean comment failed"
[ "$(jq -r '.state' <<<"$close_out")" = "closed" ] || fail "unexpected close output: $close_out"

set +e
run_fj close 10 --comment "leaks secret-token" 2>/dev/null
ec=$?
set -e
[ "$ec" -eq 2 ] || fail "close with denied comment expected exit 2, got $ec"

echo 'scripts/fj denylist and API helper tests passed'
