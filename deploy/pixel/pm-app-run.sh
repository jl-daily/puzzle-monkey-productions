#!/data/data/com.termux/files/usr/bin/bash
# Copy to ~/pm-app/run.sh on the Pixel.
cd "$HOME/pm-app"
termux-wake-lock
export PM_DB_PATH="$HOME/pm-app/pm.db"
export PORT=3001
exec node --env-file-if-exists=.env server.js
