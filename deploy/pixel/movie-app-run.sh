#!/data/data/com.termux/files/usr/bin/bash
# Copy to ~/movie-app/run.sh on the Pixel.
cd "$HOME/movie-app"
termux-wake-lock
export MOVIE_DB_PATH="$HOME/movie-app/movie.db"
export PORT=3002
exec node --env-file-if-exists=.env server.js
