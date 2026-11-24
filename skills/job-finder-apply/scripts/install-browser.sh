#!/usr/bin/env bash
set -euo pipefail

tool="${1:-playwright-cli}"
with_skill=0

for arg in "$@"; do
  case "$arg" in
    playwright-cli|agent-browser) tool="$arg" ;;
    --with-skill) with_skill=1 ;;
    -h|--help)
      echo "Usage: $0 [playwright-cli|agent-browser] [--with-skill]"
      exit 0
      ;;
  esac
done

case "$tool" in
  playwright-cli)
    if command -v playwright-cli >/dev/null 2>&1; then
      echo "playwright-cli is already installed: $(command -v playwright-cli)"
      exit 0
    fi
    echo "Installing @playwright/cli globally..."
    npm install -g @playwright/cli@latest
    echo "Installed playwright-cli: $(command -v playwright-cli || echo 'check PATH')"
    ;;
  agent-browser)
    if command -v agent-browser >/dev/null 2>&1; then
      echo "agent-browser is already installed: $(command -v agent-browser)"
    else
      echo "Installing agent-browser globally..."
      npm install -g agent-browser
      agent-browser install
    fi
    if [ "$with_skill" -eq 1 ]; then
      echo "Installing vercel-labs/agent-browser skill pack..."
      npx -y skills add vercel-labs/agent-browser
    fi
    ;;
  *)
    echo "Unsupported browser tool: $tool (expected playwright-cli or agent-browser)" >&2
    exit 1
    ;;
esac
