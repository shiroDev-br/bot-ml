#!/usr/bin/env bash
# Envia o código para a VPS, reconstrói a imagem e reinicia os serviços (as migrações rodam sozinhas).
set -euo pipefail
cd "$(dirname "$0")/.."
npm run -s typecheck
npm test --silent
rsync -az --delete --exclude node_modules --exclude .git --exclude secrets --exclude .env --exclude data ./ root@187.127.38.71:/opt/bot-mercadolivre/
ssh root@187.127.38.71 'cd /opt/bot-mercadolivre && free -m | sed -n 2p && docker compose up -d --build --remove-orphans && docker compose ps'
