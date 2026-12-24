# Why everything runs on a phone now

## The pivot (Mac → Pixel 4 XL)

Originally these apps were hosted from a Mac (and before that, a paid
Railway deployment was considered). In December 2026 hosting moved to a
Pixel 4 XL permanently plugged in at home, running Termux.

Why:

- **Free and always on.** No subscription. The phone is plugged in 24/7,
  so unlike the Mac it doesn't sleep, update-reboot, or hit FileVault
  lockouts at boot.
- **Private by construction.** Access is over the home LAN and the
  Tailscale tailnet (`http://<phone>:3002` etc.) — no public URL, no
  accounts/passwords in the apps themselves.
- **Close enough is good enough.** These are single-user apps; a phone
  CPU handles them easily, and the SQLite databases live right next to
  the server forever.

Trade-off accepted: Android aggressively kills background processes.
The mitigations that make it work:

- Termux runs under `runit` supervision (`deploy/pixel/services/*/run`),
  so a crashed app restarts itself.
- Apps take a Termux wake-lock (`termux-wake-lock` in the `run.sh`
  launchers) and Termux's battery setting is **Unrestricted**.
- Android 12+'s phantom-process killer caps apps at 32 processes.
  With Invidious's stack the phone sits at ~50 processes, so the cap
  was raised once, from a computer over ADB:

  ```sh
  adb shell device_config put activity_manager max_phantom_processes 2147483647
  ```

  Without this, Android periodically culled random Termux processes —
  supervisors, app servers — with no crash in the logs.

## What's running on the phone

| Port | Service | Notes |
|------|---------|-------|
| 3002 | movie-app (this repo) | Node bundle `server.js`, SQLite `movie.db` |
| 3001 | pm-app (separate repo) | Node bundle `server.js`, SQLite `pm.db` |
| 3003 | Invidious | Plain stock build, direct on 3003 |
| 8282 | invidious-companion | Inside proot-distro Debian; mints PO tokens |
| 8888 | egress proxy | `deploy/pixel/egress-proxy.py`, localhost only |
| 5433 | PostgreSQL | Invidious database |

The apps are runtime-portable: Bun on the Mac for development, Node on
the phone — same code, built with
`bun build src/index.ts --target=node --outfile=server.js`.

Nightly `VACUUM INTO` snapshots of both app databases are kept on the
phone (`backups/backup.sh`).

## Invidious experiments, and why plain won

Several attempts were made to improve on stock Invidious and rolled
back:

- **Shorts-filter front door** (proxy on 3003, backend on 3005):
  fragile, added a hop to every request.
- **Forced DASH / 1080p experiments** and **cast-HLS routes**:
  playback broke or stalled; buffering got worse, not better.
- **OAuth session mode** for the companion: upstream marks it
  not-working with Invidious and it can shadow-ban the account. Removed.
- **Mac-chained egress**: routing the Pixel's traffic through the Mac
  was tried to stabilize PO-token validation, but it made the phone
  depend on the Mac being awake. The final setup is Pixel-only:
  `deploy/pixel/egress-proxy.py` forces direct **IPv4** egress, because
  the phone's rotating IPv6 privacy addresses kept invalidating PO
  tokens / googlevideo URLs mid-flight (403s), while the household IPv4
  is stable — and identical whether or not any other machine is awake.

What remains is the plain build: Invidious + companion + PostgreSQL,
all on the phone, serving directly on port 3003.

## Failure mode to expect

Intermittent buffering on *uncached* videos is normal: every few
minutes the companion revalidates its PO token, and player requests
that land in that window can stall ~30s or 500. Cached pages and
already-seen videos are instant. This is inherent to running the
companion on a phone behind a rotating-IP uplink; IPv4 egress keeps
the windows short and infrequent.

If ports stop answering entirely, the phone was pruned again: open
Termux, run `sshd`, leave the app open — supervision can then be
re-attached over SSH.
