#!/data/data/com.termux/files/usr/bin/bash
# Installs the movie app on an Android phone via Termux.
# Run from Termux after copying movie-app-phone.tar.gz into ~/.
set -euo pipefail

pkg install -y nodejs python python-pip
# Taste.io lookups shell out to taste.py, which needs curl_cffi's browser TLS
# impersonation to get past Cloudflare. Without this every lookup is null.
pip install --no-cache-dir curl_cffi

mkdir -p "$HOME/movie-app"
tar xzf "$HOME/movie-app-phone.tar.gz" -C "$HOME/movie-app"

cat > "$HOME/movie-app/run.sh" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
cd "$HOME/movie-app"
termux-wake-lock
export MOVIE_DB_PATH="$HOME/movie-app/movie.db"
export PORT=3002
exec node --env-file-if-exists=.env server.js
EOF
chmod +x "$HOME/movie-app/run.sh"

# Start on boot (requires the Termux:Boot app from F-Droid, opened once).
mkdir -p "$HOME/.termux/boot"
cat > "$HOME/.termux/boot/movie-app.sh" <<'EOF'
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock
nohup "$HOME/movie-app/run.sh" > "$HOME/movie-app/app.log" 2>&1 &
EOF
chmod +x "$HOME/.termux/boot/movie-app.sh"

nohup "$HOME/movie-app/run.sh" > "$HOME/movie-app/app.log" 2>&1 &
sleep 3
curl -sS -o /dev/null -w "local app: %{http_code}\n" "http://127.0.0.1:3002/"
echo "IP: $(ip -4 addr show wlan0 2>/dev/null | grep -o 'inet [0-9.]*' | cut -d' ' -f2)"
