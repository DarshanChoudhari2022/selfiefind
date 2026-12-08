#!/usr/bin/env bash
# One-command setup on a fresh Ubuntu 22.04/24.04 VM (Oracle Cloud Always Free, ARM or x86).
#   curl -fsSL https://raw.githubusercontent.com/DarshanChoudhari2022/selfiefind/main/deploy/oracle-setup.sh | bash
# Re-run it any time to update to the latest code.
set -euo pipefail
REPO="${REPO:-https://github.com/DarshanChoudhari2022/selfiefind.git}"
DIR="$HOME/selfiefind"

if ! command -v docker >/dev/null; then
  echo ">> Installing Docker"
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
fi

# Oracle Ubuntu images block ports with iptables even when the security list allows them.
echo ">> Opening ports 80 and 443"
for p in 80 443; do
  sudo iptables -C INPUT -p tcp --dport $p -j ACCEPT 2>/dev/null || sudo iptables -I INPUT 6 -p tcp --dport $p -j ACCEPT
done
sudo sh -c 'command -v netfilter-persistent >/dev/null && netfilter-persistent save' || true

if [ -d "$DIR/.git" ]; then
  git -C "$DIR" pull --ff-only
else
  git clone "$REPO" "$DIR"
fi
cd "$DIR"

if [ ! -f .env ]; then
  IP=$(curl -fsS https://api.ipify.org)
  DOMAIN="${DOMAIN:-$(echo "$IP" | tr . -).sslip.io}"
  cp .env.example .env
  sed -i "s|^SECRET_KEY=.*|SECRET_KEY=$(openssl rand -base64 48 | tr -d '\n/+=')|" .env
  sed -i "s|^PUBLIC_URL=.*|PUBLIC_URL=https://$DOMAIN|" .env
  sed -i "s|^CORS_ORIGINS=.*|CORS_ORIGINS=https://$DOMAIN|" .env
  sed -i "s|^DOMAIN=.*|DOMAIN=$DOMAIN|" .env
  sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 16)|" .env
  sed -i "s|^DATABASE_URL=.*|# DATABASE_URL=  (empty = use the local database on this VM)|" .env
  sed -i "s|^STORAGE_BACKEND=.*|STORAGE_BACKEND=local|" .env
  read -rp "Paste your Google API key: " KEY </dev/tty
  sed -i "s|^GOOGLE_API_KEY=.*|GOOGLE_API_KEY=$KEY|" .env
  echo ">> Your site will be https://$DOMAIN"
fi

echo ">> Building and starting (first build takes ~5-10 minutes)"
sudo docker compose up -d --build
WORKERS="${WORKERS:-$(( $(nproc) >= 4 ? 2 : 1 ))}"
sudo docker compose up -d --scale worker="$WORKERS"
sudo docker compose ps
echo ">> Done. Open $(grep ^PUBLIC_URL .env | cut -d= -f2) (HTTPS certificate can take a minute)."
