import type { Hono } from "hono";
import { getItemById, updateItem } from "./db";
import { tmdb } from "./tmdb";
import { scheduleEpisodePush } from "./sheet";
import { transferToShows2026 } from "./archive";
import { today } from "./constants";

// True when season s is fully watched, is the show's last known season, and no
// later season has progress yet, so stamping the show finished (Currently Watching
// Started/Finished) is correct.
export function isLastSeasonDone(
  prog: Record<string, number[]>,
  counts: Record<string, number> | null,
  s: number,
): boolean {
  const count = counts ? counts[s] : undefined;
  if (count == null || (prog[s] || []).length < count) return false;
  const known = Object.keys(counts || {}).map(Number);
  if (known.length && s !== Math.max(...known)) return false;
  for (const sn of Object.keys(prog).map(Number)) {
    if (sn > s && (prog[sn] || []).length) return false;
  }
  return true;
}

// Mark/unmark the next watched episode. With a body.season the call targets a
// specific season (per-season tracking); otherwise the current season is the
// highest one with progress (else the first known season, else 1), and a
// completed season simply stops there — it never rolls into the next season,
// which only starts once the user explicitly starts it (season chip / next
// season button). Per-season episode counts are fetched from TMDB lazily and
// cached on the item. The first
// episode watched stamps ep_started_at; finishing the last episode stamps
// ep_finished_at and watched_at (both pushed to the sheet's Started/Finished
// columns for the Currently Watching tab). If watched_at already held a date
// from a previous year (an earlier season's completion), the last-season
// completion refreshes it to today and preserves the old date on
// first_watched_at — otherwise the stale year blocks the Shows-2026 filing.
export function registerEpisodes(app: Hono) {
  app.post("/api/items/:id/episodes", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const op = body.op === "dec" ? "dec" : "inc";
    const item = getItemById(c.req.param("id"));
    if (!item) return c.json({ error: "not found" }, 404);
    if (item.kind !== "tv")
      return c.json({ error: "only tv shows track episodes" }, 400);
    const before = item.episode_progress || {};
    const had = Object.keys(before).some((k) => (before[k] || []).length > 0);
    const prog: Record<string, number[]> = {};
    for (const [k, v] of Object.entries(before)) prog[k] = [...v];
    let counts = item.season_counts;
    const seasonArg = Number(body.season);
    const perSeason = Number.isFinite(seasonArg) && seasonArg >= 1;
    let s = perSeason
      ? seasonArg
      : Math.max(0, ...Object.keys(prog).map(Number));
    if (!s) {
      const known = Object.keys(counts || {}).map(Number);
      s = known.length ? Math.min(...known) : 1;
    }
    // Refresh counts when the season is unknown OR is the latest known one:
    // TMDB lists a new season's episodes gradually, so its cached count can
    // lag (e.g. 1 of 10 listed) and would finish the season after one tap.
    const knownSeasons = counts ? Object.keys(counts).map(Number) : [];
    if (
      !counts ||
      counts[s] == null ||
      s === Math.max(0, ...knownSeasons)
    ) {
      try {
        const d = await tmdb(`/tv/${item.tmdb_id}`);
        counts = {};
        for (const sn of d.seasons || []) {
          if (sn.season_number > 0) counts[sn.season_number] = sn.episode_count;
        }
      } catch {}
    }
    const touched = new Set<number>();
    if (op === "inc") {
      const arr = prog[s] || [];
      const count = counts ? counts[s] : undefined;
      const last = arr.length ? Math.max(...arr) : 0;
      if (count == null || last < count) {
        prog[s] = [...new Set([...arr, last + 1])];
      }
      // A completed season stops here: never roll into the next season
      // automatically. A new season starts only when the user explicitly
      // starts it — it shouldn't begin the moment it exists (James doesn't
      // start new seasons right away).
      touched.add(s);
    } else {
      let removed = false;
      if (perSeason) {
        const arr = (prog[s] || []).slice().sort((a, b) => b - a);
        if (arr.length) {
          prog[s] = arr.slice(1);
          if (!prog[s].length) delete prog[s];
          removed = true;
          touched.add(s);
        }
      } else {
        for (const sn of Object.keys(prog)
          .map(Number)
          .sort((a, b) => b - a)) {
          const arr = (prog[sn] || []).slice().sort((a, b) => b - a);
          if (!arr.length) continue;
          prog[sn] = arr.slice(1);
          if (!prog[sn].length) delete prog[sn];
          removed = true;
          touched.add(sn);
          break;
        }
      }
      if (!removed) return c.json(getItemById(item.id));
    }
    const now = Object.keys(prog).some((k) => (prog[k] || []).length > 0);
    const patch: {
      episode_progress: Record<string, number[]>;
      ep_started_at?: string | null;
      ep_finished_at?: string | null;
      watched_at?: string | null;
      first_watched_at?: string | null;
    } = { episode_progress: prog };
    if (!now) {
      patch.ep_started_at = null;
      patch.ep_finished_at = null;
    } else {
      if (!had) patch.ep_started_at = item.ep_started_at || today();
      if (op === "dec") {
        patch.ep_finished_at = null;
      } else if (
        // Show-level finish is gated the same way on every path: only the
        // show's last known season completing stamps the show done. A
        // mid-show season finishing (S1 of 3) records its own
        // season_dates.finished_at but must never finish/archive the whole
        // show off Currently Watching.
        isLastSeasonDone(prog, counts, s)
      ) {
        if (!item.ep_finished_at) patch.ep_finished_at = today();
        if (!item.watched_at) {
          patch.watched_at = today();
        } else if (
          String(item.watched_at).slice(0, 4) !== today().slice(0, 4)
        ) {
          // A show whose earlier season completed in a previous year still
          // carries that old watched_at (the stamp below only ever set it once),
          // which makes finished2026() false and silently blocks the move onto
          // Shows 2026. Finishing the last season now is a fresh completion, so
          // refresh watched_at to today and keep the original viewing date on
          // first_watched_at (the card shows "Watched X · first Y").
          if (item.first_watched_at == null)
            patch.first_watched_at = item.watched_at;
          patch.watched_at = today();
        }
      }
    }
    // Per-season start/finish dates: first episode stamps started_at, reaching a
    // season's full count stamps finished_at, and decrementing back past those
    // points clears them again (matching the show-level started/finished rules).
    const sdates = { ...(item.season_dates || {}) };
    for (const sn of touched) {
      const arr = prog[sn] || [];
      const count = counts ? counts[sn] : undefined;
      const prev = { ...(sdates[sn] || {}) };
      const next = {
        started_at: prev.started_at ?? null,
        finished_at: prev.finished_at ?? null,
      };
      if (arr.length) {
        if (!next.started_at) next.started_at = today();
        if (count != null && arr.length >= count) {
          if (!next.finished_at) next.finished_at = today();
        } else {
          next.finished_at = null;
        }
      } else {
        next.started_at = null;
        next.finished_at = null;
      }
      if (next.started_at || next.finished_at) sdates[sn] = next;
      else delete sdates[sn];
    }
    const seasonDates = Object.keys(sdates).length ? sdates : null;
    const changed =
      JSON.stringify(prog) !== JSON.stringify(before) ||
      (patch.ep_started_at !== undefined &&
        patch.ep_started_at !== item.ep_started_at) ||
      (patch.ep_finished_at !== undefined &&
        patch.ep_finished_at !== item.ep_finished_at) ||
      (patch.watched_at !== undefined &&
        patch.watched_at !== item.watched_at) ||
      (patch.first_watched_at !== undefined &&
        patch.first_watched_at !== item.first_watched_at) ||
      JSON.stringify(seasonDates) !== JSON.stringify(item.season_dates);
    if (!changed) return c.json(getItemById(item.id));
    let updated = updateItem(item.id, {
      episode_progress: prog,
      season_counts: counts || null,
      season_dates: seasonDates,
      ep_started_at:
        patch.ep_started_at === undefined
          ? item.ep_started_at
          : patch.ep_started_at,
      ep_finished_at:
        patch.ep_finished_at === undefined
          ? item.ep_finished_at
          : patch.ep_finished_at,
      watched_at:
        patch.watched_at === undefined ? item.watched_at : patch.watched_at,
      first_watched_at:
        patch.first_watched_at === undefined
          ? item.first_watched_at
          : patch.first_watched_at,
    });
    if (!updated) return c.json({ error: "not found" }, 404);
    const wasFinished =
      !!item.watched_at && String(item.watched_at).startsWith("2026");
    if (!wasFinished) updated = transferToShows2026(updated);
    scheduleEpisodePush(updated, prog, counts);
    return c.json(updated);
  });
}
