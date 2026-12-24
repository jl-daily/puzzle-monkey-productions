# puzzle-monkey-productions

Built with ChipotlAI: the movie watchlist website of James' dreams.

## James' Watchlist

Personal movie/TV watchlist for James and Diana: ratings (J and D),
reviews, and a separate history entry per watch, all in one place —
no subscription, no platform remembering it for you.

Built collaboratively since August 2026: the feature ideas come from
James; ChipotlAI, then OpenCode (CLI, with brief detours to Aider and
Freebuff for cheaper tokens), and finally the OpenCode desktop app
handled the implementation, testing, and deployment — including
running it all from a permanently plugged-in Pixel 4 XL. One `main`
branch throughout; the branching was in the tooling.

### Things that came out of that collaboration

- **Per-watch history, not overwrites.** Rewatching *Dune* in 2026
  doesn't erase the 2021 watch. Each viewing keeps its own scores and
  review; the card shows the latest watch up top and the history below.
- **Two ratings, side by side.** Every title carries James's score (J)
  and Diana's (D), each with its own review — half the point of the
  list is watching together.
- **External taste, at a glance.** Taste.io scores for movies *and*
  shows, plus Letterboxd ★ averages linking straight to the film page.
- **Ways to pick tonight's watch.** A spin-reveal slot and Genre Night
  rows that mirror the movie cards — same scores, same chips, same
  Oscar 🏆 and Diana-confirmed 🧩 toggles.
- **A TV episode tracker.** Seasons, episode counts, start/finish
  dates, and a “currently watching” shelf that always knows what
  episode is next.
- **A Google Sheet as the durable ledger.** The site and a spreadsheet
  stay in sync year-by-year tabs deep, so the data never lives in only
  one place (and an edit to a rewatch can never clobber an older
  year's row).
- **Free, private, self-hosted everything.** The site runs 24/7 off a
  permanently plugged-in Pixel 4 XL — no monthly bill, no public URL,
  reachable from the home network and a private Tailscale tailnet
  (which is also how Diana gets in with zero extra setup). A
  self-hosted Invidious sits next to it on the same phone, so watching
  a trailer doesn't mean handing viewing history to YouTube.

### Under the hood

Bun + Hono backend (portable: Node on the phone), vanilla JS frontend,
SQLite storage, TMDB for metadata, Google Sheet + Taste.io sync.
See [docs/PIXEL_PIVOT.md](docs/PIXEL_PIVOT.md) for why a phone hosts
this instead of a Mac.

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
