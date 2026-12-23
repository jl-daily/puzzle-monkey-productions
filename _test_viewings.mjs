// Viewings history checks: score/review edits mirror into the current
// viewing; starting a rewatch freezes history; sheet score/review pushes
// for movies target only the current viewing's tab.
// Run: stub gateway + server with a scratch DB (see harness), then:
//   TEST_BASE=http://localhost:3013 STUB_LOG=/tmp/stub-sheet.log bun _test_viewings.mjs
import { readFileSync } from "node:fs";
const BASE = process.env.TEST_BASE || "http://localhost:3013";
const SHEET_LOG = process.env.STUB_LOG || "/tmp/stub-sheet.log";
const results = [];
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  results.push(ok);
  console.log(ok ? "PASS" : "FAIL", "|", name, "|", `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
};
const req = async (method, path, body) => {
  const r = await fetch(BASE + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${await r.text()}`);
  return r.json();
};
const all = () => req("GET", "/api/items");
const one = async (id) => (await all()).find((x) => x.id === id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sheetCmds = () => {
  try { return readFileSync(SHEET_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); }
  catch { return []; }
};
let logStart = sheetCmds().length;
const cmdsFor = (t) => sheetCmds().slice(logStart).filter((c) => c.title === t);
const reset = () => { logStart = sheetCmds().length; };

// Seed a movie via by-title (TMDB lookup happens server-side; use a known title).
const item = await req("POST", "/api/items/by-title", { title: "Dune", year: "2021", list: "2021" }).catch(async () => {
  return await req("POST", "/api/items/by-title", { title: "Dune", list: "2021" });
});
const id = item.id;
console.log("seeded:", item.title, item.year, id);
check("seed is a movie", item.kind, "movie");

// First viewing: score + review via top-level fields.
let u = await req("PATCH", `/api/items/${id}`, { my_rating: 81, review: "first take" });
check("top-level mirrored", [u.my_rating, u.review], [81, "first take"]);
check("one viewing created", (u.movie_viewings || []).length, 1);
check("viewing mirrors", [(u.movie_viewings[0] || {}).my_rating, (u.movie_viewings[0] || {}).review], [81, "first take"]);

// Diana fields are independent.
u = await req("PATCH", `/api/items/${id}`, { di_rating: 90, di_review: "di first" });
check("di independent", [u.my_rating, u.di_rating, u.review, u.di_review], [81, 90, "first take", "di first"]);
check("viewing di mirrors", [(u.movie_viewings[0] || {}).di_rating, (u.movie_viewings[0] || {}).di_review], [90, "di first"]);

// Start a new viewing via endpoint.
reset();
u = await req("POST", `/api/items/${id}/viewings`, { date: "2026-12-22" });
check("two viewings after rewatch start", (u.movie_viewings || []).length, 2);
check("history frozen", [(u.movie_viewings[0] || {}).my_rating, (u.movie_viewings[0] || {}).review], [81, "first take"]);
check("fresh viewing blank", [(u.movie_viewings[1] || {}).my_rating, (u.movie_viewings[1] || {}).review], [null, null]);
check("top-level reset for new viewing", [u.my_rating, u.review], [null, null]);

// Editing the fresh viewing must not touch history.
u = await req("PATCH", `/api/items/${id}`, { my_rating: 75, review: "rewatch take" });
check("new viewing edited", [(u.movie_viewings[1] || {}).my_rating, (u.movie_viewings[1] || {}).review], [75, "rewatch take"]);
check("history untouched", [(u.movie_viewings[0] || {}).my_rating, (u.movie_viewings[0] || {}).review], [81, "first take"]);

// Sheet score push for a movie targets only the current viewing tab.
await sleep(600);
reset();
u = await req("PATCH", `/api/items/${id}`, { my_rating: 76 });
await sleep(1200);
const scores = cmdsFor(item.title).filter((c) => c.op === "score");
console.log("score cmds:", JSON.stringify(scores));
check("score push scoped to 2026 tab", scores.every((c) => c.tab === "2026"), true);
check("score push carries new J", scores.some((c) => c.j === 76), true);

console.log(results.every(Boolean) ? "\nALL_PASS" : "\nSOME_FAILED");
process.exit(results.every(Boolean) ? 0 : 1);
