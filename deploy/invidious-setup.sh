#!/data/data/com.termux/files/usr/bin/bash
# Invidious on the Pixel 4 XL (Termux), alongside movie-app (3002) and pm-app (3001).
# Invidious itself serves on 3003; PostgreSQL on 127.0.0.1:5433; the companion
# on 127.0.0.1:8282. Companion and Invidious both run their official Linux
# builds inside a proot-distro Debian rootfs — Android's own Deno gets 403s
# from YouTube's PO-token validation, and the static Invidious binary cannot
# resolve DNS against Android (no /etc/resolv.conf). The companion also runs
# there because the gnu build's TLS/DNS behaviour is the tested one.
#
# Egress: all YouTube traffic goes through ~/invidious/egress-proxy/proxy.py
# (127.0.0.1:8888), a tiny CONNECT proxy that forces IPv4 upstreams. The
# phone's rotating IPv6 privacy addresses otherwise invalidate PO tokens and
# googlevideo URLs mid-flight (intermittent 403s). Companion uses it via the
# PROXY env var; Invidious via the http_proxy config block.
#
# Restart caveat: SIGTERM does not propagate through proot-distro, so
# `sv restart` can hang on the Invidious/companion services. Kill the guest
# binary instead (pkill -f '[i]nvidious_companion' / '[.]/invidious') and
# runit restarts it.
#
# Supervision caveat: a runsvdir started over SSH gets killed by Android
# within ~20 minutes (along with its oldest runsv children). The boot-script
# runsvdir (Termux:Boot context) is the long-lived one; if services lose
# supervision mid-session, recover each with:
#   setsid $PREFIX/bin/runsv $SVDIR/<service> >/dev/null 2>&1 </dev/null &
#
# One-time staging (done from the Mac):
#   1. Pull the arm64 image layers from Quay (anonymous token flow), extract
#      `invidious/` (static binary + assets + config + locales) into
#      ~/invidious/app on the phone. The release build is fully static.
#   2. Download invidious_companion-aarch64-unknown-linux-gnu.tar.gz from
#      iv-org/invidious-companion releases (verify its sha256), place it in
#      $PREFIX/tmp, extract into ~/invidious/companion-bin on the phone.
#
# This script (phone-side, idempotent): PostgreSQL data dir + schema,
# secrets/config generation, runit services, guest CA certs, boot lines.
set -eu
INV="$HOME/invidious"
P="$PREFIX"
ROOTFS="$P/var/lib/proot-distro/containers/debian"

[ -x "$INV/app/invidious" ] || { echo "stage ~/invidious/app first (see header)"; exit 1; }
[ -x "$INV/companion-bin/invidious_companion" ] || { echo "stage ~/invidious/companion-bin first"; exit 1; }
[ -d "$ROOTFS" ] || { echo "run: proot-distro install debian"; exit 1; }

# --- PostgreSQL -------------------------------------------------------------
if [ ! -f "$INV/pgdata/postgresql.conf" ]; then
  initdb -D "$INV/pgdata" -U invidious --auth=trust -E UTF8 --locale=C >/dev/null 2>&1
  cat >> "$INV/pgdata/postgresql.conf" <<EOF
listen_addresses = '127.0.0.1'
port = 5433
shared_buffers = 64MB
max_connections = 30
EOF
  pg_ctl -D "$INV/pgdata" -l "$INV/pgdata.log" -w start
  createdb -h 127.0.0.1 -p 5433 -U invidious invidious
  for f in channels videos channel_videos users session_ids nonces annotations playlists playlist_videos; do
    psql -h 127.0.0.1 -p 5433 -U invidious -d invidious -v ON_ERROR_STOP=1 -q < "$INV/app/config/sql/$f.sql"
  done
  pg_ctl -D "$INV/pgdata" -w stop
fi

# --- Secrets + Invidious config ----------------------------------------------
if [ ! -f "$INV/secrets.env" ]; then
  umask 077
  {
    printf 'COMPANION_KEY=%s\n' "$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 16)"
    printf 'HMAC_KEY=%s\n' "$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 32)"
    printf 'DB_PASSWORD=%s\n' "$(tr -dc 'A-Za-z0-9' </dev/urandom | head -c 20)"
  } > "$INV/secrets.env"
  chmod 600 "$INV/secrets.env"
fi
# shellcheck disable=SC1091
. "$INV/secrets.env"
umask 077
cat > "$INV/app/config/config.yml" <<EOF
host_binding: 0.0.0.0
# Backend port is 3005; the Shorts-filter proxy owns the public 3003 and
# forwards here (external_port stays 3003 so generated URLs use the filter).
port: 3005
external_port: 3003
https_only: false
statistics_enabled: false
registration_enabled: false
check_tables: true
hmac_key: "$HMAC_KEY"
invidious_companion:
  - private_url: "http://127.0.0.1:8282/companion"
invidious_companion_key: "$COMPANION_KEY"
db:
  user: invidious
  password: "$DB_PASSWORD"
  host: 127.0.0.1
  port: 5433
  dbname: invidious
http_proxy:
  type: http
  host: 127.0.0.1
  port: 8888
EOF
chmod 600 "$INV/app/config/config.yml"

# --- Guest wrappers (executed inside the Debian proot) ------------------------
# Paths under $HOME are visible in the guest at the same absolute location
# (proot-distro binds Termux home). Guest /opt is shadowed by Android's, so
# nothing lives there.
cat > "$INV/companion-bin/run.sh" <<EOF
#!/bin/sh
export SERVER_SECRET_KEY="$COMPANION_KEY"
export PORT=8282 HOST=127.0.0.1
export PROXY=http://127.0.0.1:8888
export CACHE_DIRECTORY=$HOME/invidious/cache
exec $HOME/invidious/companion-bin/invidious_companion
EOF
chmod 700 "$INV/companion-bin/run.sh"

cat > "$INV/app/run-invidious.sh" <<EOF
#!/bin/sh
export SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
cd $HOME/invidious/app
exec ./invidious
EOF
chmod +x "$INV/app/run-invidious.sh"

# Guest CA bundle for the static binary's TLS (Alpine cert.pem path differs),
# plus tzdata: Crystal looks up zone names like US/Eastern (stored from the
# client's timezone cookie) in /usr/share/zoneinfo, and Debian 13's tzdata
# dropped the legacy US/* links — recreate them as symlinks.
proot-distro login debian -- sh -c \
  'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates tzdata; ln -sf certs/ca-certificates.crt /etc/ssl/cert.pem; mkdir -p /usr/share/zoneinfo/US; ln -sf ../America/New_York /usr/share/zoneinfo/US/Eastern; ln -sf ../America/Chicago /usr/share/zoneinfo/US/Central; ln -sf ../America/Denver /usr/share/zoneinfo/US/Mountain; ln -sf ../America/Los_Angeles /usr/share/zoneinfo/US/Pacific; ln -sf ../America/Anchorage /usr/share/zoneinfo/US/Alaska; ln -sf ../Pacific/Honolulu /usr/share/zoneinfo/US/Hawaii; ln -sf ../America/Phoenix /usr/share/zoneinfo/US/Arizona' >/dev/null 2>&1 || true

# --- runit services ------------------------------------------------------------
mk_log() {
  mkdir -p "$P/var/service/$1/log" "$INV/$2"
  printf '#!/data/data/com.termux/files/usr/bin/sh\nexec svlogd -tt %s/%s\n' "$INV" "$2" \
    > "$P/var/service/$1/log/run"
  chmod +x "$P/var/service/$1/log/run"
}
mk_log invidious-db svlog-db
mk_log invidious-companion svlog-companion
mk_log invidious svlog-invidious
mk_log invidious-egress svlog-egress

[ -f "$INV/egress-proxy/proxy.py" ] || { echo "stage ~/invidious/egress-proxy/proxy.py first (see header)"; exit 1; }
cat > "$P/var/service/invidious-egress/run" <<EOF
#!/data/data/com.termux/files/usr/bin/sh
exec $P/bin/python3 $HOME/invidious/egress-proxy/proxy.py
EOF
chmod +x "$P/var/service/invidious-egress/run"

cat > "$P/var/service/invidious-db/run" <<EOF
#!/data/data/com.termux/files/usr/bin/sh
exec $P/bin/postgres -D $HOME/invidious/pgdata
EOF
cat > "$P/var/service/invidious-companion/run" <<EOF
#!/data/data/com.termux/files/usr/bin/sh
exec $P/bin/proot-distro login debian -- $HOME/invidious/companion-bin/run.sh
EOF
cat > "$P/var/service/invidious/run" <<EOF
#!/data/data/com.termux/files/usr/bin/sh
until $P/bin/pg_isready -h 127.0.0.1 -p 5433 >/dev/null 2>&1; do sleep 2; done
exec $P/bin/proot-distro login debian -- $HOME/invidious/app/run-invidious.sh
EOF
chmod +x "$P/var/service/invidious-db/run" "$P/var/service/invidious-companion/run" "$P/var/service/invidious/run"
touch "$P/var/service/postgres/down" 2>/dev/null || true   # stock Termux pg service: unused

BOOT="$HOME/.termux/boot/movie-app.sh"
grep -q 'sv" up invidious' "$BOOT" || cat >> "$BOOT" <<EOF
"$P/bin/sv" up invidious-db 2>/dev/null || true
"$P/bin/sv" up invidious-egress 2>/dev/null || true
"$P/bin/sv" up invidious-companion 2>/dev/null || true
"$P/bin/sv" up invidious 2>/dev/null || true
EOF

echo "invidious stack configured; check: curl http://127.0.0.1:3003/api/v1/stats"
