// How old is Trivy's list of known flaws? Scans can be minutes old and still
// miss every flaw published since this was built (Trivy published nothing new
// from 2026-12-31 on). Asked from the Trivy server's /version page, the only
// page its network policy lets us read.
export interface TrivyDb {
  /** When Trivy built it. */
  updatedAt: string;
  /** When our server last downloaded it. */
  downloadedAt: string | null;
}

const isoOrNull = (s: unknown) => {
  const d = typeof s === "string" ? new Date(s) : undefined;
  return d && d.getTime() > 0 ? d.toISOString() : null;
};

export function parseVersion(body: unknown): TrivyDb {
  const db = (body as { VulnerabilityDB?: Record<string, unknown> } | null)?.VulnerabilityDB;
  const updatedAt = isoOrNull(db?.UpdatedAt);
  if (!updatedAt) throw new Error("the Trivy server gave no database date");
  return { updatedAt, downloadedAt: isoOrNull(db?.DownloadedAt) };
}

export async function trivyDb(server: string): Promise<TrivyDb> {
  const res = await fetch(new URL("/version", server), { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`Trivy server /version: HTTP ${res.status}`);
  return parseVersion(await res.json());
}
