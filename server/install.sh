#!/usr/bin/env bash
# Vinayak Tiffin Service — one-time install on Ubuntu (Nginx + MySQL + Node.js already installed)
# Run from the project folder:   sudo bash server/install.sh
set -euo pipefail

APP=vinayak-tiffin
DB=vinayak_tiffin
DBUSER=vinayak
PORT=3107
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$APP_DIR/server/.env"

say()  { printf '\n\033[1;33m==> %s\033[0m\n' "$*"; }
die()  { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*"; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Please run with sudo:  sudo bash server/install.sh"

# ---------- 1. check tools ----------
say "Checking Node.js, MySQL and Nginx"
NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || die "Node.js not found for sudo. If you installed it with nvm, run:  sudo env \"PATH=\$PATH\" bash server/install.sh"
NODE_MAJOR="$("$NODE_BIN" -v | sed 's/^v\([0-9]*\).*/\1/')"
[ "$NODE_MAJOR" -ge 18 ] || die "Node.js 18 or newer is needed (you have $("$NODE_BIN" -v))."
NPM_BIN="$(dirname "$NODE_BIN")/npm"; [ -x "$NPM_BIN" ] || NPM_BIN="$(command -v npm || true)"
[ -n "$NPM_BIN" ] || die "npm not found."
command -v mysql >/dev/null || die "MySQL client not found (sudo apt install mysql-client)."
command -v nginx >/dev/null || die "Nginx not found."
echo "Node $("$NODE_BIN" -v), $(mysql --version | head -c 60), $(nginx -v 2>&1)"

# ---------- 2. database ----------
say "Setting up MySQL database '$DB'"
if [ -f "$ENV_FILE" ] && grep -q '^DB_PASSWORD=' "$ENV_FILE"; then
  DBPASS="$(grep '^DB_PASSWORD=' "$ENV_FILE" | cut -d= -f2-)"
else
  # mixed case + digits + symbol, so it passes MySQL's password policy
  DBPASS="Vt_$(openssl rand -hex 14)_K9x"
fi
if ! mysql -u root -e "SELECT 1" >/dev/null 2>&1; then
  read -rsp "MySQL root password: " MYSQL_PWD; echo; export MYSQL_PWD
  mysql -u root -e "SELECT 1" >/dev/null 2>&1 || die "Could not log in to MySQL as root."
fi
mysql -u root <<SQL
CREATE DATABASE IF NOT EXISTS \`$DB\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '$DBUSER'@'localhost' IDENTIFIED BY '$DBPASS';
CREATE USER IF NOT EXISTS '$DBUSER'@'127.0.0.1' IDENTIFIED BY '$DBPASS';
ALTER USER '$DBUSER'@'localhost' IDENTIFIED BY '$DBPASS';
ALTER USER '$DBUSER'@'127.0.0.1' IDENTIFIED BY '$DBPASS';
GRANT ALL PRIVILEGES ON \`$DB\`.* TO '$DBUSER'@'localhost';
GRANT ALL PRIVILEGES ON \`$DB\`.* TO '$DBUSER'@'127.0.0.1';
FLUSH PRIVILEGES;
SQL
mysql -u root "$DB" < "$APP_DIR/server/schema.sql"
DB_SOCKET="$(mysql -u root -N -B -e 'SELECT @@socket' 2>/dev/null || true)"
[ -S "$DB_SOCKET" ] || DB_SOCKET="/var/run/mysqld/mysqld.sock"
unset MYSQL_PWD
echo "Tables ready."

# ---------- 3. app settings ----------
say "Writing server/.env"
cat > "$ENV_FILE" <<ENV
# Vinayak Tiffin Service settings (keep this file private)
PORT=$PORT
HOST=127.0.0.1
DB_SOCKET=$DB_SOCKET
DB_HOST=127.0.0.1
DB_PORT=3306
DB_NAME=$DB
DB_USER=$DBUSER
DB_PASSWORD=$DBPASS
ENV

# ---------- 4. install packages ----------
say "Installing Node packages"
cd "$APP_DIR/server"
"$NPM_BIN" install --omit=dev --no-audit --no-fund

# ---------- 5. run as a service ----------
say "Creating system service '$APP'"
RUN_USER=www-data
case "$NODE_BIN" in /root/*|/home/*) RUN_USER="${SUDO_USER:-root}";; esac
chown root:"$(id -gn "$RUN_USER")" "$ENV_FILE"; chmod 640 "$ENV_FILE"
cat > "/etc/systemd/system/$APP.service" <<UNIT
[Unit]
Description=Vinayak Tiffin Service
After=network.target mysql.service mariadb.service

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$APP_DIR/server
ExecStart=$NODE_BIN server.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now "$APP" >/dev/null 2>&1
systemctl restart "$APP"
sleep 2
curl -sf "http://127.0.0.1:$PORT/health" >/dev/null || { journalctl -u "$APP" -n 20 --no-pager; die "App did not start (log above)."; }
echo "App is running on port $PORT."

# ---------- 6. nginx ----------
say "Configuring Nginx"
PUBLIC_PORT=80
OTHER_SITES="$(ls /etc/nginx/sites-enabled 2>/dev/null | grep -v -x -e default -e "$APP" || true)"
STOCK_DEFAULT=no
if [ -e /etc/nginx/sites-enabled/default ] && grep -q 'root /var/www/html' /etc/nginx/sites-enabled/default \
   && [ -z "$(ls /var/www/html 2>/dev/null | grep -v '^index.nginx-debian.html$')" ]; then
  STOCK_DEFAULT=yes
fi
if [ -n "$OTHER_SITES" ] || { [ -e /etc/nginx/sites-enabled/default ] && [ "$STOCK_DEFAULT" = no ]; }; then
  PUBLIC_PORT=8080
  echo "Other websites found on this Nginx, so the tiffin site will use port 8080 (your other sites are untouched)."
fi
cat > "/etc/nginx/sites-available/$APP" <<NGINX
server {
    listen $PUBLIC_PORT$( [ "$PUBLIC_PORT" = 80 ] && echo " default_server" );
    listen [::]:$PUBLIC_PORT$( [ "$PUBLIC_PORT" = 80 ] && echo " default_server" );
    server_name _;
    client_max_body_size 1m;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
NGINX
ln -sf "/etc/nginx/sites-available/$APP" "/etc/nginx/sites-enabled/$APP"
if [ "$PUBLIC_PORT" = 80 ] && [ "$STOCK_DEFAULT" = yes ]; then
  rm -f /etc/nginx/sites-enabled/default
  echo "Turned off Nginx's 'Welcome to nginx' page (restore: sudo ln -s /etc/nginx/sites-available/default /etc/nginx/sites-enabled/)."
fi
if ! nginx -t 2>/tmp/$APP-nginx.txt; then
  cat /tmp/$APP-nginx.txt
  rm -f "/etc/nginx/sites-enabled/$APP"
  die "Nginx config test failed; nothing was changed in Nginx."
fi
systemctl reload nginx

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow "$PUBLIC_PORT/tcp" >/dev/null && echo "Firewall: opened port $PUBLIC_PORT."
fi

# ---------- done ----------
IP="$(curl -s -m 5 https://api.ipify.org || true)"; [ -n "$IP" ] || IP="$(hostname -I | awk '{print $1}')"
URL="http://$IP$( [ "$PUBLIC_PORT" = 80 ] || echo ":$PUBLIC_PORT" )"
say "Done!"
echo "Customer page:   $URL"
echo "Admin dashboard: $URL/#admin   (PIN 1234 — change it in Settings)"
echo
echo "If the page doesn't open, allow port $PUBLIC_PORT in your cloud provider's firewall / security group."
