#!/bin/sh
# Copy to ~/invidious/companion-bin/run.sh on the Pixel (runs inside proot Debian).
# Set SERVER_SECRET_KEY to the same key as invidious_companion_key in the
# Invidious config.yml. Never commit the real key.
export SERVER_SECRET_KEY="CHANGE_ME"
export PORT=8282 HOST=127.0.0.1
export JOBS_YOUTUBE_SESSION_FREQUENCY="*/15 * * * *"
export PROXY=http://127.0.0.1:8888
export CACHE_DIRECTORY=/data/data/com.termux/files/home/invidious/cache
exec /data/data/com.termux/files/home/invidious/companion-bin/invidious_companion
