#!/usr/bin/env bash
# Roda um ciclo do coletor agora, na VPS.  Uso: npm run collect:vps [-- --dry-run]
set -euo pipefail
ssh root@187.127.38.71 "cd /opt/bot-mercadolivre && docker compose exec -T worker xvfb-run -a npm run -s collect -- $*"
