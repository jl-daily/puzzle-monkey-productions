import { tmdb } from "./tmdb";
import { updateItem, type Item } from "./db";

// Letterboxd has no public API, but every film page exposes its weighted
// average as JSON-LD aggregateRating. IMDb ids are the reliable bridge:
// letterboxd.com/imdb/<id>/ redirects to the exact film page, remakes and all.
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

export type Letterboxd = { rating: number; slug: string; url: string };

const cache = new Map<number, Letterboxd>();
const tried = new Map<number, number>();
const inFlight = new Set<number>();
const RETRY_MS = 10 * 60 * 1000;

function parseRating(html: string): number | null {
  const m = html.match(
    /"aggregateRating"\s*:\s*\{[^}]*?"ratingValue"\s*:\s*([0-9]+(?:\.[0-9]+)?)/,
  );
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0 || n > 5) return null;
  return Math.round(n * 10) / 10;
}

export async function letterboxdFor(
  tmdbId: number,
  imdbId?: string | null,
): Promise<Letterboxd | null> {
  const hit = cache.get(tmdbId);
  if (hit) return hit;

  let imdb = imdbId || null;
  if (!imdb) {
    try {
      const d = await tmdb(`/movie/${tmdbId}`);
      imdb = d.imdb_id || null;
    } catch {
      return null;
    }
  }
  if (!imdb) return null;

  let res: Response;
  try {
    res = await fetch(`https://letterboxd.com/imdb/${imdb}/`, {
      redirect: "follow",
      headers: {
        accept: "text/html,application/xhtml+xml",
        "user-agent": UA,
      },
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    return null;
  }
  if (!res.ok) {
    console.warn(`letterboxd: ${res.status} for ${imdb}`);
    return null;
  }

  const slug = new URL(res.url).pathname.match(/^\/film\/([^/]+)/)?.[1];
  if (!slug) return null;

  const html = await res.text();
  const rating = parseRating(html);
  if (rating == null) return null;

  const found = { rating, slug, url: `https://letterboxd.com/film/${slug}/` };
  cache.set(tmdbId, found);
  return found;
}

// Best-effort background pull used when a movie is added. Never throws and
// throttles repeats so a card refresh can't hammer Letterboxd.
export function pullLetterboxd(it: Item, imdbId?: string | null): void {
  if (it.kind !== "movie" || it.letterboxd_rating != null) return;
  if (inFlight.has(it.tmdb_id)) return;
  const last = tried.get(it.tmdb_id) ?? 0;
  if (Date.now() - last < RETRY_MS) return;
  tried.set(it.tmdb_id, Date.now());
  inFlight.add(it.tmdb_id);
  void (async () => {
    try {
      const found = await letterboxdFor(it.tmdb_id, imdbId);
      if (found) {
        updateItem(it.id, {
          letterboxd_rating: found.rating,
          letterboxd_slug: found.slug,
        });
        console.log(`letterboxd: "${it.title}" -> ${found.rating}`);
      }
    } catch (e) {
      console.error(`letterboxd: lookup failed for "${it.title}": ${e}`);
    } finally {
      inFlight.delete(it.tmdb_id);
    }
  })();
}
