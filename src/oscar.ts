import { getItemById, listItems, updateItem } from "./db";
import type { Item } from "./db";
import { tmdb } from "./tmdb";

// How the Oscars tab gauges "buzz": recent Google News mentions of the title
// alongside the word Oscar, how many of those read like awards coverage, and
// TMDB popularity as a mainstream-interest backstop. The score is a 0–100
// snapshot, cached on the row so rendering the tab never hits the network.

const WINDOW_DAYS = 60;
const CONCURRENCY = 4;
const TIMEOUT_MS = 12_000;

const AWARD_WORDS = [
  "oscar",
  "academy award",
  "award",
  "nominee",
  "nomination",
  "frontrunner",
  "front-runner",
  "contender",
  "predict",
  "best picture",
  "best actor",
  "best actress",
  "best director",
  "gold derby",
  "bafta",
  "golden globe",
  "critics choice",
  "sag award",
  "directors guild",
  "producers guild",
];

// The RSS endpoint gives recent stories; the search page is what a tap should
// open (RSS in a browser is not useful to a person).
function query(title: string): string {
  return encodeURIComponent(`"${title}" Oscar`);
}

export function oscarSearchUrl(title: string): string {
  return `https://news.google.com/search?q=${query(title)}&hl=en-US&gl=US&ceid=US:en`;
}

function newsFeedUrl(title: string): string {
  return `https://news.google.com/rss/search?q=${query(title)}&hl=en-US&gl=US&ceid=US:en`;
}

type NewsStats = {
  recent: number;
  awards: number;
  headlines: string[];
};

function decodeEntities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) =>
      String.fromCharCode(parseInt(n, 16)),
    )
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

function parseNews(xml: string, now: Date): NewsStats {
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  let recent = 0;
  let awards = 0;
  const awardHeads: string[] = [];
  const otherHeads: string[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    const title = item.match(/<title>([\s\S]*?)<\/title>/)?.[1];
    const pub = item.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1];
    if (!title || !pub) continue;
    const date = new Date(pub);
    if (Number.isNaN(date.getTime())) continue;
    const ageDays = (now.getTime() - date.getTime()) / 86_400_000;
    if (ageDays > WINDOW_DAYS || ageDays < -2) continue;
    recent += 1;
    const headline = decodeEntities(title);
    const low = headline.toLowerCase();
    const isAwards = AWARD_WORDS.some((w) => low.includes(w));
    if (isAwards) awards += 1;
    if (!seen.has(headline)) {
      seen.add(headline);
      (isAwards ? awardHeads : otherHeads).push(headline);
    }
  }

  return {
    recent,
    awards,
    headlines: [...awardHeads, ...otherHeads].slice(0, 4),
  };
}

async function fetchNews(it: Item): Promise<NewsStats> {
  const res = await fetch(newsFeedUrl(it.title), {
    headers: {
      accept: "application/rss+xml, application/xml, text/xml",
      "user-agent": "Mozilla/5.0 (compatible; movie-app/1.0)",
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`news ${res.status}`);
  return parseNews(await res.text(), new Date());
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

async function fetchPopularity(it: Item): Promise<number> {
  const d = await withTimeout(tmdb(`/${it.kind}/${it.tmdb_id}`), TIMEOUT_MS);
  return typeof d.popularity === "number" && Number.isFinite(d.popularity)
    ? d.popularity
    : 0;
}

// 60 days of coverage (capped at 30 stories), awards-flavoured hits (capped at
// 20), and popularity (capped at 60) each contribute a slice of 100.
export function buzzScore(
  recent: number,
  awards: number,
  popularity: number,
): number {
  const newsPart = Math.min(1, Math.max(0, recent) / 30) * 55;
  const awardPart = Math.min(1, Math.max(0, awards) / 20) * 30;
  const popPart = Math.min(1, Math.max(0, popularity) / 60) * 15;
  return Math.round(newsPart + awardPart + popPart);
}

async function refreshOne(it: Item): Promise<Item | null> {
  const [news, popularity] = await Promise.allSettled([
    fetchNews(it),
    fetchPopularity(it),
  ]);
  if (news.status === "rejected" && popularity.status === "rejected") {
    console.warn(
      `oscar: no data for "${it.title}" (${news.reason}; ${popularity.reason})`,
    );
    return null;
  }
  if (news.status === "rejected")
    console.warn(`oscar: news failed for "${it.title}": ${news.reason}`);
  if (popularity.status === "rejected")
    console.warn(
      `oscar: TMDB popularity failed for "${it.title}": ${popularity.reason}`,
    );

  const stats = news.status === "fulfilled" ? news.value : null;
  const recent = stats?.recent ?? it.buzz_news ?? 0;
  const awards = stats?.awards ?? it.buzz_awards ?? 0;
  const headlines = stats?.headlines ?? it.buzz_headlines ?? [];
  const pop = popularity.status === "fulfilled" ? popularity.value : 0;

  return updateItem(it.id, {
    buzz: buzzScore(recent, awards, pop),
    buzz_news: recent,
    buzz_awards: awards,
    buzz_at: new Date().toISOString(),
    buzz_headlines: headlines,
  });
}

export type OscarRefresh = { updated: number; items: Item[] };

// One run at a time: the tab's refresh button and the automatic refresh after
// flagging a title would otherwise race each other into Google's rate limit.
let inFlight: Promise<OscarRefresh> | null = null;

export function refreshOscarBuzz(ids?: string[]): Promise<OscarRefresh> {
  if (inFlight) return inFlight;
  inFlight = run(ids).finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function run(ids?: string[]): Promise<OscarRefresh> {
  const targets = ids
    ? ids
        .map((id) => getItemById(id))
        .filter((it): it is Item => !!it && it.oscar && it.kind === "movie")
    : listItems().filter((it) => it.oscar && it.kind === "movie");

  const queue = [...targets];
  const items: Item[] = [];
  const worker = async () => {
    for (;;) {
      const it = queue.shift();
      if (!it) return;
      try {
        const updated = await refreshOne(it);
        if (updated) items.push(updated);
      } catch (err) {
        console.warn(`oscar: refresh failed for "${it.title}":`, err);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker),
  );
  return { updated: items.length, items };
}
