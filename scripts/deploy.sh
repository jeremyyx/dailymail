#!/usr/bin/env bash
set -euo pipefail

echo "=========================================="
echo "  Daily Mail — One-Click Deploy Launcher"
echo "=========================================="
echo ""

if [ ! -f .env ]; then
  cp .env.example .env
  RAND_SECRET=$(openssl rand -hex 24 2>/dev/null || node -e "console.log(require('crypto').randomBytes(24).toString('hex'))")
  if [[ "$OSTYPE" == "darwin"* ]]; then
    sed -i '' "s|change-this-to-a-random-32-char-string|$RAND_SECRET|g" .env
  else
    sed -i "s|change-this-to-a-random-32-char-string|$RAND_SECRET|g" .env
  fi
  echo "Created .env with a generated local encryption secret."
fi

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  echo "Docker detected. Building and starting Daily Mail container..."
  docker compose up -d --build
  PORT_VAL=$(grep -E '^PORT=' .env | cut -d'=' -f2 || echo "3001")
  echo ""
  echo "Daily Mail is live at: http://127.0.0.1:${PORT_VAL:-3001}"
  echo "Configure 1-click Gmail & Outlook OAuth directly inside the web UI or via .env."
else
  echo "Docker is not running — launching natively with Node.js..."
  npm run build
  PORT_VAL=$(grep -E '^PORT=' .env | cut -d'=' -f2 || echo "3001")
  echo "Daily Mail is starting at: http://127.0.0.1:${PORT_VAL:-3001}"
  npm start
fi
