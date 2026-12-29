#!/usr/bin/env bash
# =============================================================================
# AZ Dashboard – deploy to Azure App Service (free) + Static Web Apps (free).
# Run in Azure Cloud Shell (Bash). Safe to run again: it updates what exists.
#
#   Backend  → App Service, Linux, F1 Free plan (Node 22)
#   Frontend → Static Web Apps, Free plan
#   Database → the existing Azure Database for PostgreSQL flexible server (B1ms)
#
# F1 limits: 60 CPU minutes a day, 1 GB RAM, 1 GB disk, sleeps when idle (the
# first request after a pause takes ~30–60 s). Fine for testing and reviews.
# =============================================================================
set -euo pipefail

ORG=azenergystudio
BACKEND_BRANCH=${BACKEND_BRANCH:-main}
FRONTEND_BRANCH=${FRONTEND_BRANCH:-E-1}
WORK=$HOME/azdash-build
CFG=$HOME/.azdash-appservice   # answers saved here (not secrets) for the next run

ask() { local var=$1 prompt=$2 def=${3:-}; local cur=${!var:-$def}; read -rp "$prompt${cur:+ [$cur]}: " v; printf -v "$var" '%s' "${v:-$cur}"; }
[ -f "$CFG" ] && source "$CFG"

echo "== AZ Dashboard – App Service setup"
ask RG        "Resource group"                                  "azdash-test"
ask LOCATION  "Region for the backend (same as the database)"   "centralindia"
ask APP       "Backend app name (unique, letters/digits/-)"     "azdash-api-$RANDOM"
ask WEB       "Frontend name (Static Web App)"                  "azdash-web"
ask WEB_LOC   "Frontend region (eastasia, westeurope, eastus2, centralus, westus2)" "eastasia"
ask DB_SERVER "PostgreSQL server name (without .postgres.database.azure.com)" "azdash-db-test"
ask DB_USER   "PostgreSQL admin user"                           "azdashadmin"
read -rsp "PostgreSQL admin password: " DB_PASS; echo
read -rsp "GitHub token (read access to both repositories): " GH_TOKEN; echo
ask DATA_MODE "Data: 'fresh' (empty, new super admin) or 'copy' (you copy your PC databases afterwards)" "copy"
if [ "$DATA_MODE" = "fresh" ]; then
  ask SA_EMAIL "Super admin email" "admin@azes.com"
  read -rsp "Super admin password (new, strong): " SA_PASS; echo
fi
cat > "$CFG" <<EOF
RG=$RG; LOCATION=$LOCATION; APP=$APP; WEB=$WEB; WEB_LOC=$WEB_LOC; DB_SERVER=$DB_SERVER; DB_USER=$DB_USER; DATA_MODE=$DATA_MODE
EOF

DB_HOST="$DB_SERVER.postgres.database.azure.com"
enc() { python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1],safe=""))' "$1"; }
DATABASE_URL="postgresql://$(enc "$DB_USER"):$(enc "$DB_PASS")@$DB_HOST:5432/azdash?schema=public&sslmode=require"
API_URL="https://$APP.azurewebsites.net"

echo "== 1/7 Database 'azdash'"
az postgres flexible-server db show -g "$RG" -s "$DB_SERVER" -d azdash -o none 2>/dev/null \
  || az postgres flexible-server db create -g "$RG" -s "$DB_SERVER" -d azdash -o none

echo "== 2/7 App Service plan (F1 Free) and web app"
az appservice plan show -g "$RG" -n azdash-plan -o none 2>/dev/null \
  || az appservice plan create -g "$RG" -n azdash-plan -l "$LOCATION" --is-linux --sku F1 -o none
az webapp show -g "$RG" -n "$APP" -o none 2>/dev/null \
  || az webapp create -g "$RG" -p azdash-plan -n "$APP" --runtime "NODE:22-lts" -o none
az webapp update -g "$RG" -n "$APP" --https-only true -o none

echo "== 3/7 Database firewall: allow the web app (and this Cloud Shell for the migration)"
IPS=$(az webapp show -g "$RG" -n "$APP" --query possibleOutboundIpAddresses -o tsv | tr ',' ' ')
i=0
for ip in $IPS; do
  i=$((i+1))
  az postgres flexible-server firewall-rule create -g "$RG" -n "$DB_SERVER" -r "app-$i" \
    --start-ip-address "$ip" --end-ip-address "$ip" -o none
done
MYIP=$(curl -s https://api.ipify.org)
az postgres flexible-server firewall-rule create -g "$RG" -n "$DB_SERVER" -r cloudshell-temp \
  --start-ip-address "$MYIP" --end-ip-address "$MYIP" -o none

echo "== 4/7 Download code"
rm -rf "$WORK" && mkdir -p "$WORK" && cd "$WORK"
git clone -q --depth 1 -b "$BACKEND_BRANCH" "https://x-access-token:$GH_TOKEN@github.com/$ORG/az-dashboard-backend.git" backend
git clone -q --depth 1 -b "$FRONTEND_BRANCH" "https://x-access-token:$GH_TOKEN@github.com/$ORG/az-dashboard-frontend.git" frontend

echo "== 5/7 Frontend (Static Web App, Free)"
az staticwebapp show -g "$RG" -n "$WEB" -o none 2>/dev/null \
  || az staticwebapp create -g "$RG" -n "$WEB" -l "$WEB_LOC" --sku Free -o none
WEB_HOST=$(az staticwebapp show -g "$RG" -n "$WEB" --query defaultHostname -o tsv)
WEB_URL="https://$WEB_HOST"
cd "$WORK/frontend"
echo "VITE_API_BASE_URL=$API_URL" > .env.production.local
npm ci --no-audit --no-fund
NODE_OPTIONS=--max-old-space-size=2048 npm run build
# Single-page app: every page address loads index.html.
cat > dist/staticwebapp.config.json <<'EOF'
{
  "navigationFallback": { "rewrite": "/index.html", "exclude": ["/assets/*", "/*.{png,jpg,jpeg,svg,ico,webp,woff,woff2,css,js,json,txt}"] },
  "globalHeaders": { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin", "X-Frame-Options": "DENY" }
}
EOF
SWA_TOKEN=$(az staticwebapp secrets list -g "$RG" -n "$WEB" --query properties.apiKey -o tsv)
npx -y @azure/static-web-apps-cli@latest deploy ./dist --deployment-token "$SWA_TOKEN" --env production

echo "== 6/7 Backend build"
cd "$WORK/backend"
npm ci --no-audit --no-fund
npx prisma generate
npm run build
if [ "$DATA_MODE" = "fresh" ]; then
  DATABASE_URL="$DATABASE_URL" npx prisma migrate deploy
  DATABASE_URL="$DATABASE_URL" SUPER_ADMIN_EMAIL="$SA_EMAIL" SUPER_ADMIN_PASSWORD="$SA_PASS" SEED_SAMPLE_DATA=false npx prisma db seed
fi
npm prune --omit=dev --no-audit --no-fund
rm -f "$WORK/backend.zip"
zip -qr "$WORK/backend.zip" dist node_modules package.json prisma
echo "Package size: $(du -h "$WORK/backend.zip" | cut -f1)"

echo "== 7/7 Backend settings and deploy"
EXISTING_JWT=$(az webapp config appsettings list -g "$RG" -n "$APP" --query "[?name=='JWT_SECRET'].value" -o tsv)
JWT=${EXISTING_JWT:-$(openssl rand -hex 32)}
EXISTING_REFRESH=$(az webapp config appsettings list -g "$RG" -n "$APP" --query "[?name=='JWT_REFRESH_SECRET'].value" -o tsv)
REFRESH=${EXISTING_REFRESH:-$(openssl rand -hex 32)}
az webapp config appsettings set -g "$RG" -n "$APP" -o none --settings \
  "DATABASE_URL=$DATABASE_URL" \
  "JWT_SECRET=$JWT" JWT_EXPIRES_IN=1d "JWT_REFRESH_SECRET=$REFRESH" JWT_REFRESH_EXPIRES_IN=7d \
  "CORS_ORIGINS=$WEB_URL" "CORS_ORIGIN=$WEB_URL" "APP_URL=$WEB_URL" \
  NODE_ENV=production BODY_LIMIT=25mb UPLOAD_DIR=/home/uploads AUDIT_LOG_RETENTION_DAYS=365 \
  ALERTS_ENABLED=false \
  SCM_DO_BUILD_DURING_DEPLOYMENT=false WEBSITE_RUN_FROM_PACKAGE=1
az webapp config set -g "$RG" -n "$APP" --startup-file "node dist/src/main.js" -o none
az webapp deploy -g "$RG" -n "$APP" --src-path "$WORK/backend.zip" --type zip -o none
az webapp restart -g "$RG" -n "$APP" -o none

# The Cloud Shell address is only needed for the migration.
az postgres flexible-server firewall-rule delete -g "$RG" -n "$DB_SERVER" -r cloudshell-temp --yes -o none || true

echo
echo "Done."
echo "  Dashboard: $WEB_URL"
echo "  API:       $API_URL   (first request after a pause can take up to a minute)"
[ "$DATA_MODE" = "copy" ] && echo "  Next: copy your PC databases into 'azdash' and 'az_org_miza' (guide Part 5), then: az webapp restart -g $RG -n $APP"
echo "  Logs: az webapp log tail -g $RG -n $APP"
