# puzzle-monkey-productions

Using ChipotlAI to build the movie watchlist website of my dreams.

## James' Watchlist

Personal movie/TV watchlist app. Bun + Hono backend, vanilla JS frontend,
SQLite storage, TMDB for metadata, optional Google Sheet + Taste.io sync.

## Run locally

```sh
cp .env.example .env   # fill in keys
bun install
bun run dev            # http://localhost:3002
```

Taste.io lookups go through `taste.py`, which needs
`pip3 install curl_cffi` (it impersonates a browser TLS fingerprint to get past
Cloudflare). Without it every lookup silently returns no score. To fill gaps in
bulk: `bun src/taste-fill.ts 2026` (add `--dry` to preview).

Letterboxd has no public API; `src/letterboxd.ts` goes TMDB IMDb id →
`letterboxd.com/imdb/<id>/` (which redirects to the exact film page) and reads
the page's JSON-LD average. The rating and slug are stored per item, and cards
show a ★ chip linking to the film. New movies pull it in the background; older
cards use the ★ ? chip to fetch on demand.

## Host it 24/7 (Pixel 4 XL + Termux, current setup)

The app currently runs on a permanently plugged-in Pixel 4 XL under
Termux + Node + runit, on port **3002**, next to pm-app (3001) and a
self-hosted Invidious (3003). Access is over the home LAN or Tailscale —
no public URL needed. The long version of why we pivoted from the Mac to
the phone, the Android process-killer mitigations, and the live service
definitions (`deploy/pixel/`) are in [docs/PIXEL_PIVOT.md](docs/PIXEL_PIVOT.md).
Setup scripts: `deploy/termux-setup.sh`, `deploy/invidious-setup.sh`.

## Host it 24/7 (Railway, alternative)

1. Push this repo to GitHub.
2. Railway → New Project → Deploy from GitHub repo.
3. Add a **Volume**, mount path `/data` (holds the SQLite DB).
4. Set env vars from `.env.example` (`TMDB_API_KEY`, `SHEET_URL`,
   `SHEET_TOKEN`, `TASTE_REFRESH_TOKEN`, `STABLE_URL` = your Railway domain).
5. Deploy. Railway sets `PORT` automatically; the app picks it up.

No tunnels needed — the host URL is permanent. Point `STABLE_URL` at it so
the sheet gateway stays in sync.
