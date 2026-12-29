#!/usr/bin/env bash
# AZ Dashboard — test server set-up on one small Ubuntu VM (Azure free B1s).
#
# Installs Node.js 22, Caddy (automatic HTTPS) and the two apps:
#   https://<your domain>/        -> frontend (built React files)
#   https://<your domain>/api/... -> backend (NestJS on port 3001)
# The database is Azure Database for PostgreSQL (free B1ms), created in the portal first.
#
# Run on the VM:  bash setup-app-vm.sh
# Safe to run again: it skips what is already done.
set -euo pipefail

APP=/opt/azdash
ORG=azenergystudio
BACKEND_BRANCH=${BACKEND_BRANCH:-main}
FRONTEND_BRANCH=${FRONTEND_BRANCH:-E-1}

echo "== AZ Dashboard test server set-up =="
read -rp "Domain for the dashboard (e.g. dashboard.azenergy.com): " DOMAIN
read -rp "Your email (for HTTPS certificate notices): " ACME_EMAIL
read -rsp "GitHub token with read access to both repositories: " GH_TOKEN; echo
read -rp "PostgreSQL server name (e.g. azdash-db.postgres.database.azure.com): " DB_HOST
read -rp "PostgreSQL admin user name: " DB_USER
read -rsp "PostgreSQL admin password: " DB_PASS; echo
read -rp "Super admin email for the dashboard [admin@azes.com]: " SA_EMAIL
SA_EMAIL=${SA_EMAIL:-admin@azes.com}
read -rsp "Super admin password (new, strong): " SA_PASS; echo
read -rp "Load the sample villa data for testing? [Y/n]: " SAMPLE
[[ "${SAMPLE:-Y}" =~ ^[Nn] ]] && SEED_SAMPLE=false || SEED_SAMPLE=true

echo "-- 1/7 Swap (the free VM has only 1 GB memory; builds need more)"
if ! swapon --show | grep -q /swapfile; then
  sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab >/dev/null
fi

echo "-- 2/7 Packages: Node.js 22, Git, PostgreSQL client, Caddy"
if ! command -v node >/dev/null || [[ "$(node -v)" != v22* ]]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
fi
sudo apt-get install -y nodejs git postgresql-client debian-keyring debian-archive-keyring apt-transport-https curl gnupg
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update && sudo apt-get install -y caddy
fi

echo "-- 3/7 Code from GitHub"
sudo mkdir -p "$APP" && sudo chown "$USER":"$USER" "$APP" && chmod 755 "$APP"
git config --global credential.helper store
printf 'https://x-access-token:%s@github.com\n' "$GH_TOKEN" > ~/.git-credentials && chmod 600 ~/.git-credentials
[ -d "$APP/backend/.git" ] || git clone -b "$BACKEND_BRANCH" "https://github.com/$ORG/az-dashboard-backend.git" "$APP/backend"
[ -d "$APP/frontend/.git" ] || git clone -b "$FRONTEND_BRANCH" "https://github.com/$ORG/az-dashboard-frontend.git" "$APP/frontend"

echo "-- 4/7 Database"
enc() { python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1"; }
ADMIN_URL="postgresql://$(enc "$DB_USER"):$(enc "$DB_PASS")@$DB_HOST:5432/postgres?sslmode=require"
psql "$ADMIN_URL" -tc "SELECT 1 FROM pg_database WHERE datname='azdash'" | grep -q 1 || psql "$ADMIN_URL" -c "CREATE DATABASE azdash"
DATABASE_URL="postgresql://$(enc "$DB_USER"):$(enc "$DB_PASS")@$DB_HOST:5432/azdash?schema=public&sslmode=require"

echo "-- 5/7 Backend"
mkdir -p "$APP/uploads"
if [ ! -f "$APP/backend/.env" ]; then
  cat > "$APP/backend/.env" <<EOF
DATABASE_URL="$DATABASE_URL"
JWT_SECRET=$(openssl rand -hex 32)
JWT_EXPIRES_IN=1d
JWT_REFRESH_SECRET=$(openssl rand -hex 32)
JWT_REFRESH_EXPIRES_IN=7d
CORS_ORIGINS=https://$DOMAIN
CORS_ORIGIN=https://$DOMAIN
PORT=3001
NODE_ENV=production
BODY_LIMIT=25mb
UPLOAD_DIR=$APP/uploads
# Activity log (IP addresses, browsers) is deleted after this many days.
AUDIT_LOG_RETENTION_DAYS=365

# AI model server (empty = AI chat off; diagnosis checks still work).
# Set after creating the AI VM, e.g. AI_BASE_URL=http://10.0.0.5:11434/v1
AI_BASE_URL=
AI_MODEL=qwen3:14b
AI_API_KEY=
AI_TIMEOUT_MS=180000
AI_REASONING_EFFORT=
AI_THINKING=off

# Link used in alert emails.
APP_URL=https://$DOMAIN
# Alert rules are checked every few minutes.
ALERTS_ENABLED=true
ALERTS_INTERVAL_MIN=5
# Alert emails through the client's mail server (empty SMTP_HOST = dashboard-only alerts).
SMTP_HOST=
SMTP_PORT=587
SMTP_USER=
SMTP_PASS=
SMTP_FROM=
EOF
  chmod 600 "$APP/backend/.env"
fi
cd "$APP/backend"
npm ci
npx prisma generate
npx prisma migrate deploy
SUPER_ADMIN_EMAIL="$SA_EMAIL" SUPER_ADMIN_PASSWORD="$SA_PASS" SEED_SAMPLE_DATA="$SEED_SAMPLE" npx prisma db seed
NODE_OPTIONS=--max-old-space-size=3072 npm run build

sudo tee /etc/systemd/system/azdash-backend.service >/dev/null <<EOF
[Unit]
Description=AZ Dashboard backend
After=network-online.target

[Service]
User=$USER
WorkingDirectory=$APP/backend
ExecStart=/usr/bin/node dist/src/main.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production
Environment=NODE_OPTIONS=--max-old-space-size=700

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now azdash-backend
sudo systemctl restart azdash-backend

echo "-- 6/7 Frontend"
cd "$APP/frontend"
echo "VITE_API_BASE_URL=https://$DOMAIN/api" > .env.production.local
npm ci
NODE_OPTIONS=--max-old-space-size=3072 npm run build
chmod -R o+rX "$APP/frontend/dist"

echo "-- 7/7 Web server with HTTPS"
sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
{
	email $ACME_EMAIL
}

$DOMAIN {
	encode gzip
	# Security headers. No third-party scripts, fonts or trackers are allowed to load.
	header {
		Strict-Transport-Security "max-age=31536000; includeSubDomains"
		X-Content-Type-Options "nosniff"
		X-Frame-Options "DENY"
		Referrer-Policy "no-referrer"
		Permissions-Policy "camera=(), microphone=(), geolocation=(), interest-cohort=()"
		Content-Security-Policy "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
		-Server
	}
	request_body {
		max_size 100MB
	}
	handle_path /api/* {
		reverse_proxy 127.0.0.1:3001
	}
	handle {
		root * $APP/frontend/dist
		try_files {path} /index.html
		file_server
	}
}
EOF
sudo systemctl reload caddy || sudo systemctl restart caddy

echo "$DOMAIN" > "$APP/domain"
echo
echo "Done. Open https://$DOMAIN and sign in as $SA_EMAIL"
echo "Backend log:  sudo journalctl -u azdash-backend -f"
echo "Update later: bash $APP/backend/deploy/update.sh"
