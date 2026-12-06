#!/usr/bin/env bash
# Pull, build and restart on the VPS. Run as the driving user from /opt/driving-app.
set -euo pipefail
cd /opt/driving-app

git pull --ff-only
npm ci --no-fund --no-audit
npm test
npm run build
sudo systemctl restart driving-api
sleep 2
curl -fsS http://127.0.0.1:3000/api/health && echo " API is up"
