#!/usr/bin/env bash
set -euo pipefail

echo "=== Installing MySQL Server on Ubuntu ==="
sudo apt-get update
sudo apt-get install -y mysql-server

sudo systemctl start mysql
sudo systemctl enable mysql

DB_NAME="${MYSQL_DATABASE:-laundry_pos}"
DB_USER="${MYSQL_USER:-laundry_user}"
DB_PASS="${MYSQL_PASSWORD:-}"

if [[ ! "$DB_NAME" =~ ^[a-zA-Z0-9_]+$ ]]; then
  echo "Error: MYSQL_DATABASE must contain only letters, numbers, and underscores."
  exit 1
fi

if [[ ! "$DB_USER" =~ ^[a-zA-Z0-9_]+$ ]]; then
  echo "Error: MYSQL_USER must contain only letters, numbers, and underscores."
  exit 1
fi

if [ -z "$DB_PASS" ]; then
  read -rsp "Enter password to create for MySQL user '$DB_USER': " DB_PASS
  echo
fi

if [ -z "$DB_PASS" ]; then
  echo "Error: password cannot be empty."
  exit 1
fi

DB_PASS_ESC="${DB_PASS//\\/\\\\}"
DB_PASS_ESC="${DB_PASS_ESC//\'/\'\'}"

echo "=== Creating database '$DB_NAME' and user '$DB_USER' ==="
sudo mysql <<SQL
CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '${DB_USER}'@'localhost' IDENTIFIED BY '${DB_PASS_ESC}';
GRANT ALL PRIVILEGES ON \`${DB_NAME}\`.* TO '${DB_USER}'@'localhost';
FLUSH PRIVILEGES;
SQL

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
echo "=== Applying schema.sql to '$DB_NAME' ==="
sudo mysql "${DB_NAME}" < "${SCRIPT_DIR}/schema.sql"

echo "=== MySQL setup complete ==="
echo "Next: export SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, MYSQL_USER, MYSQL_PASSWORD, MYSQL_DATABASE and run:"
echo "  node ${SCRIPT_DIR}/migrate-from-supabase.mjs"
