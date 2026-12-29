#!/usr/bin/env bash
# Pull the latest code from GitHub, apply database changes, rebuild and restart.
# Run on the app VM:  bash /opt/azdash/backend/deploy/update.sh
set -euo pipefail
APP=/opt/azdash

echo "-- Backend"
cd "$APP/backend"
git pull --ff-only
npm ci
npx prisma generate
npx prisma migrate deploy
NODE_OPTIONS=--max-old-space-size=3072 npm run build
sudo systemctl restart azdash-backend

echo "-- Frontend"
cd "$APP/frontend"
git pull --ff-only
npm ci
NODE_OPTIONS=--max-old-space-size=3072 npm run build
chmod -R o+rX "$APP/frontend/dist"

sleep 3
systemctl is-active --quiet azdash-backend && echo "Backend running." || { echo "Backend did not start:"; sudo journalctl -u azdash-backend -n 40 --no-pager; exit 1; }
echo "Updated: https://$(cat "$APP/domain" 2>/dev/null || echo '<your domain>')"
