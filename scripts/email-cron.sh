#!/usr/bin/env bash
# External scheduler for the CabinetFlow email queue (Hostinger VPS).
#
# Calls the protected worker endpoint; safe to run every 15 minutes and
# safe to overlap with Vercel Cron (jobs are claimed atomically).
#
# Setup on the VPS:
#   sudo install -m 700 scripts/email-cron.sh /usr/local/bin/cabinetflow-email-cron
#   sudo install -m 600 /dev/null /etc/cabinetflow-cron.env
#   sudo sh -c 'printf "CRON_SECRET=%s\nAPI_URL=%s\n" "<secret>" "https://api.example.com" > /etc/cabinetflow-cron.env'
#   crontab -e   →   */15 * * * * /usr/local/bin/cabinetflow-email-cron >> /var/log/cabinetflow-email-cron.log 2>&1
set -euo pipefail

ENV_FILE="${CABINETFLOW_CRON_ENV:-/etc/cabinetflow-cron.env}"
# shellcheck disable=SC1090
[ -f "$ENV_FILE" ] && . "$ENV_FILE"

: "${CRON_SECRET:?CRON_SECRET not set}"
: "${API_URL:?API_URL not set}"

# The secret travels in a header read from a here-string, so it never
# appears in the process list or the log.
curl --silent --show-error --fail-with-body \
  --max-time 90 --retry 2 --retry-delay 10 \
  -X POST \
  -H @- \
  "${API_URL%/}/api/cron/process-emails" <<EOF
Authorization: Bearer ${CRON_SECRET}
EOF
echo " $(date -u +%FT%TZ)"
