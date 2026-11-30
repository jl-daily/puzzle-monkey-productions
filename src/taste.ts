const IS_BUN = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const PY_DIR = (import.meta as any).dir ?? (import.meta as any).dirname ?? ".";
const PY = PY_DIR + "/../taste.py";

// Runs taste.py and returns its stdout. Bun.spawn has no Node equivalent, so
// the child-process call is chosen per runtime; failures return "" and the
// callers fall back to a null score.
async function runScore(args: string[]): Promise<string> {
  if (IS_BUN) {
    const proc = (globalThis as any).Bun.spawn(args, {
      stdout: "pipe",
      stderr: "inherit",
    });
    return await (globalThis as any).Bun.readableStreamToText(proc.stdout);
  }
  const { execFile } = await import("node:child_process");
  return await new Promise<string>((resolve) => {
    execFile(
      args[0],
      args.slice(1),
      { maxBuffer: 8 * 1024 * 1024 },
      (err, stdout) => resolve(err ? "" : String(stdout)),
    );
  });
}

export function normTitle(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

export async function tasteScore(
  title: string,
  kind?: string,
  year?: string | null,
): Promise<number | null> {
  const args = ["python3", PY, "score", title];
  if (kind) args.push(kind);
  if (year) args.push(year);
  const out = await runScore(args);
  try {
    const j = JSON.parse(out);
    return typeof j.score === "number" ? j.score : null;
  } catch {
    return null;
  }
}

export async function tasteUrl(
  title: string,
  kind?: string,
  year?: string | null,
): Promise<string | null> {
  const args = ["python3", PY, "score", title];
  if (kind) args.push(kind);
  if (year) args.push(year);
  const out = await runScore(args);
  try {
    const j = JSON.parse(out);
    if (!j.slug) return null;
    const cat = j.category === "tv" ? "tv" : "movies";
    return `https://www.taste.io/${cat}/${j.slug}`;
  } catch {
    return null;
  }
}
