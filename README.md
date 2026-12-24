# puzzle-monkey-productions

Using ChipotlAI to build the movie watchlist website of my dreams.

## James' Watchlist — my ideas, AI know-how, one perfect website

It started the week I realised ChipotlAI could do more than chat —
it could *write code*. I track a *lot* of movies and TV, I rewatch
favourites years later, and I wanted all of it in one place: my
ratings, my partner Diana's ratings, our reviews, and the story of
every watch, without paying for a subscription or trusting some
streaming service's algorithm to remember for me. So I described the
watchlist website of my dreams, and it built a first version.

Building it properly bloomed into living in the Terminal: OpenCode on
the command line became my workshop, and the little watchlist grew
into a real app — tabs by year, ratings, reviews, syncing to a
spreadsheet I actually trust. Along the way I went looking for
cheaper ways to feed the habit, briefly outsourcing tokens to other
programs — a stint with Aider, a Freebuff project still linked in this
repo — before going official and settling on the OpenCode desktop
app, where this README is being written.

The code itself never branched: one `main` line from the first commit
on 30 August 2026 to today. All the branching was in the tooling.

I brought the ideas and the taste; the AI brought the know-how:
designing the data model, writing and testing the code, and figuring
out how to run the whole thing from an old phone in my house. I decide
*what* gets built and how it should feel; it works out the *how* — and
talks me out of the occasional bad idea (looking at you,
OAuth-for-the-YouTube-proxy experiments).

### Things that came out of that collaboration

- **Per-watch history, not overwrites.** Rewatching *Dune* in 2026
  doesn't erase the 2021 watch. Each viewing keeps its own scores and
  review; the card shows the latest watch up top and the history below.
- **Two ratings, side by side.** Every title carries my score (J) and
  Diana's (D), each with its own review — because half the point of the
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
  permanently plugged-in Pixel 4 XL under my desk — no monthly bill, no
  public URL, reachable from my home network and my private Tailscale
  tailnet (which is also how Diana gets in with zero extra setup). A
  self-hosted Invidious sits next to it on the same phone, so watching
  a trailer doesn't mean handing my viewing history to YouTube.

The short version: every feature above is something I asked for
because I wanted to use it myself. The AI made it real — code, tests,
deployment, and all the unglamorous debugging of Android process
killers and YouTube proof-of-origin tokens along the way.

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
