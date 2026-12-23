import { updateItem } from "./db";
import type { Item } from "./db";
import { tasteScore } from "./taste";

const GATEWAY = process.env.SHEET_URL || "";
const GATEWAY_TOKEN = process.env.SHEET_TOKEN || "";

// Best-effort: fetch the taste.io score for an item that just landed on a
// list and store it. No-op when a score is already known.
//
// A null answer usually means taste.io has no match for that title, so remember
// when we asked and don't ask again on every render/PATCH — the card's "Taste ?"
// button retries by hand.
//
// Each lookup spawns python and hits taste.io, so a bulk move (the tidy sweep,
// a sheet reconcile) must not fan out into fifty at once: queue them and keep
// two in flight.
const tasteTried = new Map<string, number>();
const tasteQueue: Item[] = [];
let tasteBusy = 0;
const TASTE_MAX = 2;
const TASTE_RETRY_MS = 10 * 60 * 1000;

export function pullTaste(item: Item, opts: { force?: boolean } = {}): void {
  if (item.taste_score != null) return;
  const tried = tasteTried.get(item.id) ?? 0;
  if (!opts.force && Date.now() - tried < TASTE_RETRY_MS) return;
  if (tasteQueue.some((q) => q.id === item.id)) return;
  tasteTried.set(item.id, Date.now());
  tasteQueue.push(item);
  drainTaste();
}

function drainTaste(): void {
  while (tasteBusy < TASTE_MAX && tasteQueue.length) {
    const item = tasteQueue.shift()!;
    tasteBusy++;
    tasteScore(item.title, item.kind, item.year)
      .then((s) => {
        if (s == null) {
          console.log(
            `taste: no score for "${item.title}"${item.year ? ` (${item.year})` : ""}`,
          );
          return;
        }
        if (s === item.taste_score) return;
        const updated = updateItem(item.id, { taste_score: s });
        if (updated) {
          console.log(`taste: "${item.title}" -> ${s}`);
          pushScore(updated);
        }
      })
      .catch((e) =>
        console.error(`taste: lookup failed for "${item.title}": ${e}`),
      )
      .finally(() => {
        tasteBusy--;
        drainTaste();
      });
  }
}

let gatewayQueue: Promise<void> = Promise.resolve();
export function pushSheet(cmd: Record<string, unknown>): Promise<void> {
  if (!GATEWAY) return Promise.resolve();
  const run = gatewayQueue.then(async () => {
    const started = Date.now();
    try {
      const res = await fetch(GATEWAY, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: GATEWAY_TOKEN, ...cmd }),
      });
      const body = await res.text().catch(() => "");
      console.log(
        `sheet ${cmd.op} ${JSON.stringify(cmd)} -> ${res.status} ${body.slice(0, 200)} (${Date.now() - started}ms)`,
      );
    } catch (e) {
      console.error(`sheet ${cmd.op} failed: ${e}`);
    }
  });
  gatewayQueue = run;
  return run;
}

// Sheet rows are matched by title, so include year + kind to disambiguate
// duplicate titles across tabs when telling the gateway to remove a row.
export function removeCmd(it: Item, tab: string) {
  return { op: "remove", tab, title: it.title, year: it.year, kind: it.kind };
}

// The score columns the app is allowed to write for an item. A show has no
// single "J": the show tabs in the sheet keep one row per season (Archive
// <year>, Currently Watching) and column E of each row is that season's
// rating, while the app keeps one show-level rating plus per-season ones in
// season_entries. Pushing the show-level number into column E therefore
// flattens every season's score into it, and the gateway writes column E on
// every row carrying that title, not just one. The sheet sync already refuses
// to read or heal column E for a tv item, so the app stays out of it too: a
// show's J lives where it was typed. (Column E on Shows / Shows w/o Di is
// "Remaining", not a rating, and taste_score/D/status are still kept in step.)
function scoreCmd(it: Item, tab?: string): Record<string, unknown> {
  const cmd: Record<string, unknown> = {
    op: "score",
    title: it.title,
    kind: it.kind,
    taste_score: it.taste_score,
    d: it.di_rating,
  };
  if (tab) cmd.tab = tab;
  if (it.kind !== "tv") cmd.j = it.my_rating;
  return cmd;
}

export function pushScore(it: Item, tab?: string): void {
  if (!GATEWAY) return;
  let tabs = tab ? [tab] : (it.lists ?? []);
  // Movies with viewings history: score writes (including async taste pulls)
  // must land only on the current viewing's year tab, never on rows that
  // belong to earlier viewings.
  if (!tab && it.kind === "movie" && (it.movie_viewings?.length ?? 0) > 0) {
    const cur = it.movie_viewings![it.movie_viewings!.length - 1];
    const wt =
      cur.tab ??
      (it.watched_at && /^\d{4}-/.test(it.watched_at)
        ? it.watched_at.slice(0, 4)
        : null);
    if (wt) tabs = [wt];
  }
  if (!tabs.length) {
    void pushSheet(scoreCmd(it));
    return;
  }
  for (const t of tabs) void pushSheet(scoreCmd(it, t));
}

// Current-season episode summary for the sheet's CUR / Epis columns. The web UI
// shows the next-to-watch episode (last watched + 1) for an in-progress season,
// so CUR mirrors that: for an in-progress season CUR = last watched + 1; for a
// finished season CUR = the last episode. "Total Episodes" (Epis) is the
// season's episode count. When a show is finished (no active current season)
// we fall back to the highest-touched season so the figures still reflect where
// the show ended.
export function episodeSummary(it: Item): {
  cur: number | null;
  total: number | null;
} {
  const prog = it.episode_progress || {};
  const counts = it.season_counts || {};
  const seasons = Object.keys(counts)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  let s = it.current_season;
  if (s == null) {
    s =
      seasons.find((n) => {
        const arr = prog[n] || [];
        const c = counts[n];
        return arr.length && (c == null || arr.length < c);
      }) ??
      seasons[seasons.length - 1] ??
      undefined;
    if (s == null) {
      const progSeasons = Object.keys(prog)
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0)
        .sort((a, b) => b - a);
      s = progSeasons[0];
    }
  }
  if (s == null) return { cur: null, total: null };
  const arr = (prog[s] || []).slice().sort((a, b) => a - b);
  const last = arr.length ? arr[arr.length - 1] : 0;
  const total = counts[s] ?? null;
  const complete = total != null && last >= total;
  const cur = complete ? last : last + 1;
  return { cur, total };
}

// Debounce episode pushes per item so rapid +/- taps coalesce into a single
// sheet write. The gateway handles op "episodeProgress".
const episodeTimers = new Map<string, ReturnType<typeof setTimeout>>();
export function scheduleEpisodePush(
  item: Item,
  prog: Record<string, number[]>,
  counts: Record<string, number> | null,
): void {
  if (!GATEWAY) return;
  const t = episodeTimers.get(item.id);
  if (t) clearTimeout(t);
  episodeTimers.set(
    item.id,
    setTimeout(() => {
      episodeTimers.delete(item.id);
      const { cur, total } = episodeSummary(item);
      void pushSheet({
        op: "episodeProgress",
        title: item.title,
        year: item.year,
        tab: item.lists && item.lists[0],
        progress: prog,
        counts: counts || {},
        started: item.ep_started_at,
        finished: item.watched_at || item.ep_finished_at,
        cur,
        epis: total,
      });
    }, 1500),
  );
}
