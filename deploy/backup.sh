#!/usr/bin/env bash
# Nightly SQLite backup. Run from cron as the driving user:
#   15 2 * * * /opt/driving-app/deploy/backup.sh
# Needs: sudo apt install sqlite3
# Copy the backups OFF the VPS too (rclone to S3/B2/Drive, or Litestream for continuous replication):
# a backup on the same disk doesn't survive losing the VPS.
set -euo pipefail

DB=${DATABASE_PATH:-/var/lib/driving-app/app.db}
DIR=${BACKUP_DIR:-/var/lib/driving-app/backups}
KEEP_DAYS=${KEEP_DAYS:-14}

mkdir -p "$DIR"
OUT="$DIR/app-$(date -u +%Y%m%dT%H%M%SZ).db"
# .backup takes a consistent copy even while the API is writing.
sqlite3 "$DB" ".backup '$OUT'"
gzip "$OUT"
find "$DIR" -name 'app-*.db.gz' -mtime +"$KEEP_DAYS" -delete
echo "backup written: $OUT.gz"
