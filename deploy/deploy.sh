#!/usr/bin/env bash
# Update the app on the course server after pushing to GitHub. Run on the server:
#   bash ~/apps/driverbooking/deploy/deploy.sh
set -euo pipefail
cd ~/apps/driverbooking

git pull --ff-only
npm ci --no-fund --no-audit
npm run build
systemctl --user restart driverbooking
sleep 2
systemctl --user is-active driverbooking
curl -fsS http://127.0.0.1:4002/api/health && echo " API is up"
