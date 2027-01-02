// Atlas API + web server (Hono). Prototype: the Security tab's read-only
// endpoints, and the built UI from web/dist.
//
// Read-only by construction: GET routes only, and every database session is
// opened with default_transaction_read_only=on (so even a bug can't write).
// Point it at the replica service (atlas-db-ro) where possible.
//
// Login: Cloudflare Access (Authentik + passkey) in front, and every request
// must carry a valid Access token (access.ts), because the Gateway is also
// reachable on the LAN without Access. Without CF_ACCESS_* it only runs on
// loopback (local development). Authentik OIDC with group -> role mapping
// comes later (docs/projects/atlas.md, "Users and permissions").
//
// Env: DATABASE_URL (required; no password in it if DB_PASSWORD_FILE is set),
// DB_PASSWORD_FILE, DB_SSL (require|disable, default require), DB_SSL_CA_FILE
// (verify the server against this CA), HOST (127.0.0.1), PORT (8081),
// WEB_DIR (web/dist), CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD, INTERNAL_PORT,
// HOLDS_FILE (the hold list, groups.ts; unset or unreadable = no holds),
// START_PAGE_FILE (the start page's apps, start-page.ts), PROM_URL (prom.ts).
//
// INTERNAL_PORT (unset = off): a second listener for in-cluster callers with
// no Cloudflare Access token. It serves only GET /internal/top-findings (the
// worst open vulnerabilities, for Homepage) and /internal/healthz. It must
// never be routed through the Gateway: only the atlas-web-internal Service
// targets it, and the atlas-web network policy admits only Homepage to it.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { compress } from "hono/compress";
import { secureHeaders } from "hono/secure-headers";
import pg from "pg";
import { activeAlerts, query, type Sample } from "../collector/prom.ts";
import { AccessVerifier, tokenFrom, type AccessIdentity } from "./access.ts";
import { buildMedia, MEDIA_QUERIES, savedMedia, type Media } from "./media.ts";
import { buildCompliance, COMPLIANCE_QUERIES, openViolations, savedRules, type Compliance } from "./compliance.ts";
import { buildData, DATA_QUERIES, type Data } from "./data.ts";
import { loadHolds } from "./groups.ts";
import { NAS, type NasCopy } from "../collector/nas.ts";
import { buildHardware, HARDWARE_QUERIES, type Hardware } from "./hardware.ts";
import { buildHome, QUERIES, type Home, type PromAlert, type Results } from "./home.ts";
import { readQueries, savedHistory, type SavedHistory } from "./lab.ts";
import { buildNetwork, NETWORK_QUERIES, type Network } from "./network.ts";
import { exposedToInternet, exposureByWorkload, findingDetail, freshness, liveSince, openFindings, policySummary, topFindings, trend, type OpenFinding } from "./security.ts";
import { loadStartPage } from "./start-page.ts";
import { buildUpdates, savedUpdates, UPDATE_QUERIES, type UpdateResults, type Updates } from "./updates.ts";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not set");
const url = new URL(process.env.DATABASE_URL);
// pg lets the URL's (empty) password win over a `password` option, so put it in the URL.
if (process.env.DB_PASSWORD_FILE) url.password = encodeURIComponent(readFileSync(process.env.DB_PASSWORD_FILE, "utf8").trim());
const pool = new pg.Pool({
  connectionString: url.toString(),
  // CNPG serves TLS with its own CA (secret atlas-db-ca). Without the CA
  // file (local runs through a port-forward, where the hostname can't
  // match anyway) the connection is encrypted but not verified.
  ssl:
    process.env.DB_SSL === "disable"
      ? false
      : process.env.DB_SSL_CA_FILE
        ? { ca: readFileSync(process.env.DB_SSL_CA_FILE, "utf8"), rejectUnauthorized: true }
        : { rejectUnauthorized: false },
  options: "-c default_transaction_read_only=on -c statement_timeout=15000",
  max: 4,
});

const log = (msg: string, extra: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), msg, ...extra }));

// An idle connection dropping (failover, restart, network) is emitted on the
// pool; unhandled, it would crash the process. The pool reconnects on its own.
pool.on("error", (e) => log("idle database connection lost", { error: String(e) }));

// The open-findings list (17k rows) is shared by the summary and the table;
// the collector only changes it every 10 minutes.
let cache: { at: number; rows: OpenFinding[] } | undefined;
async function cachedFindings(): Promise<OpenFinding[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.rows;
  const started = Date.now();
  const holds = loadHolds(process.env.HOLDS_FILE, (e) => log("hold list unreadable, nothing is held", { error: String(e) }));
  const rows = await openFindings(pool, holds);
  cache = { at: Date.now(), rows };
  log("open findings loaded", { rows: rows.length, ms: Date.now() - started });
  return rows;
}

// The start page, shared by everyone looking and built at most every 30 s.
// One slow or broken source must not take the page down: each is read on its
// own, and buildHome says what is missing.
let home: { at: number; value: Promise<Home> } | undefined;
function cachedHome(): Promise<Home> {
  if (home && Date.now() - home.at < 30_000) return home.value;
  const entry = { at: Date.now(), value: readHome() };
  home = entry;
  entry.value.catch(() => home === entry && (home = undefined));
  return entry.value;
}

async function readHome(): Promise<Home> {
  const started = Date.now();
  const failed: string[] = [];
  const attempt = <T>(what: string, p: Promise<T>): Promise<T | undefined> =>
    p.catch((e) => {
      failed.push(`${what}: ${String(e).slice(0, 200)}`);
      return undefined;
    });
  const { page, error: pageError } = loadStartPage(process.env.START_PAGE_FILE);
  const prom: Results = {};
  const checks = new Map<string, Sample[]>();
  const [alertTexts, findings, exposure, fresh, saved] = await Promise.all([
    attempt("alert texts", activeAlerts<PromAlert>(8000)),
    attempt("findings", cachedFindings()),
    attempt("exposure", exposureByWorkload(pool)),
    attempt("freshness", freshness(pool)),
    attempt("updates", savedUpdates(pool)),
    ...(Object.keys(QUERIES) as (keyof typeof QUERIES)[]).map(async (q) => {
      const rows = await attempt(q, query(QUERIES[q], 8000));
      if (rows) prom[q] = rows;
    }),
    ...page.apps.map(async (a) => {
      const rows = a.check && (await attempt(`check ${a.name}`, query(a.check, 8000)));
      if (rows) checks.set(a.name, rows);
    }),
  ]);
  if (failed.length || pageError) log("start page incomplete", { failed, pageError });
  const ms = Date.now() - started;
  if (ms > 3000) log("start page slow", { ms });
  const updates = saved ? { counts: buildUpdates({ saved, prom: {}, apps: page.apps }).counts, github: saved.fetchedAt } : null;
  return buildHome({ updates, page, pageError, prom, alertTexts, checks, findings, exposure: exposure ?? new Map(), trivyDatabase: fresh?.database ?? null, collector: fresh?.collector ?? null });
}

// The Updates page, shared and cached the same way.
let updatesPage: { at: number; value: Promise<Updates> } | undefined;
function cachedUpdates(): Promise<Updates> {
  if (updatesPage && Date.now() - updatesPage.at < 30_000) return updatesPage.value;
  const entry = { at: Date.now(), value: readUpdatesPage() };
  updatesPage = entry;
  entry.value.catch(() => updatesPage === entry && (updatesPage = undefined));
  return entry.value;
}

async function readUpdatesPage(): Promise<Updates> {
  const failed: string[] = [];
  const prom: UpdateResults = {};
  const { page } = loadStartPage(process.env.START_PAGE_FILE);
  const [saved] = await Promise.all([
    savedUpdates(pool).catch((e) => void failed.push(`saved copy: ${String(e).slice(0, 200)}`)),
    ...(Object.keys(UPDATE_QUERIES) as (keyof typeof UPDATE_QUERIES)[]).map(async (q) => {
      try {
        prom[q] = await query(UPDATE_QUERIES[q], 8000);
      } catch (e) {
        failed.push(`${q}: ${String(e).slice(0, 200)}`);
      }
    }),
  ]);
  if (failed.length) log("updates page incomplete", { failed });
  return buildUpdates({ saved: saved as Awaited<ReturnType<typeof savedUpdates>> | undefined, prom, apps: page.apps });
}

// Hardware, Network, Data, Media and Compliance: shared and cached the same way.
function cached<T>(read: () => Promise<T>): () => Promise<T> {
  let held: { at: number; value: Promise<T> } | undefined;
  return () => {
    if (held && Date.now() - held.at < 30_000) return held.value;
    const entry = { at: Date.now(), value: read() };
    held = entry;
    entry.value.catch(() => held === entry && (held = undefined));
    return entry.value;
  };
}

/** Undefined when it failed; the page is built without it and the log says why. */
async function orSkip<T>(what: string, p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch (e) {
    log("page incomplete", { what, error: String(e).slice(0, 200) });
    return undefined;
  }
}

const readLive = async <Q extends Record<string, string>>(what: string, queries: Q) => {
  const { rows, failed } = await readQueries(queries, (q) => query(q, 8000));
  if (failed.length) log("page incomplete", { what, failed });
  return rows;
};
const readHistory = (): Promise<SavedHistory | null> => orSkip("history", savedHistory(pool)).then((h) => h ?? null);

const hardware = cached(async (): Promise<Hardware> => {
  const devices = loadStartPage(process.env.START_PAGE_FILE).page.apps.filter((a) => a.group === "Devices" && a.check);
  const checks = new Map<string, Sample[]>();
  const [rows, history, nas] = await Promise.all([
    readLive("hardware", HARDWARE_QUERIES),
    readHistory(),
    orSkip("nas", pool.query<{ data: NasCopy }>("select data from source_snapshots where name = $1", [NAS])),
    ...devices.map(async (d) => {
      const r = await orSkip(`check ${d.name}`, query(d.check!, 8000));
      if (r) checks.set(d.name, r);
    }),
  ]);
  return buildHardware({ rows, history, devices, checks, nas: nas?.rows[0]?.data ?? null });
});

const network = cached(async (): Promise<Network> => {
  const { page } = loadStartPage(process.env.START_PAGE_FILE);
  const [rows, history, exposed] = await Promise.all([readLive("network", NETWORK_QUERIES), readHistory(), orSkip("exposure", exposedToInternet(pool))]);
  return buildNetwork({ rows, history, exposed, apps: page.apps, names: page.names });
});

const data = cached(async (): Promise<Data> => buildData({ rows: await readLive("data", DATA_QUERIES), apps: loadStartPage(process.env.START_PAGE_FILE).page.apps }));

const media = cached(async (): Promise<Media> => {
  const [rows, saved] = await Promise.all([readLive("media", MEDIA_QUERIES), orSkip("media copy", savedMedia(pool))]);
  return buildMedia({ rows, saved, apps: loadStartPage(process.env.START_PAGE_FILE).page.apps });
});

const compliance = cached(async (): Promise<Compliance> => {
  const { page } = loadStartPage(process.env.START_PAGE_FILE);
  const [rows, history, saved, violations, exposure] = await Promise.all([
    readLive("compliance", COMPLIANCE_QUERIES),
    readHistory(),
    orSkip("rules", savedRules(pool)),
    orSkip("violations", openViolations(pool)),
    orSkip("exposure", exposureByWorkload(pool)),
  ]);
  return buildCompliance({ rows, history, saved, violations, exposure, apps: page.apps, words: page.rules });
});

const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 8081);
const loopback = host === "127.0.0.1" || host === "::1" || host === "localhost";
const access =
  process.env.CF_ACCESS_TEAM_DOMAIN && process.env.CF_ACCESS_AUD
    ? new AccessVerifier(process.env.CF_ACCESS_TEAM_DOMAIN, process.env.CF_ACCESS_AUD)
    : undefined;
if (!access && !loopback) throw new Error("refusing to listen beyond loopback without CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD");

const app = new Hono<{ Variables: { identity: AccessIdentity | undefined } }>();

// Middleware runs in registration order: security headers on everything
// (401s included), then the health check (no token, no data, for the
// kubelet), then the Access check in front of everything else.
app.use(
  "*",
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
    },
    referrerPolicy: "no-referrer",
    crossOriginResourcePolicy: "same-origin",
  }),
);

app.get("/api/healthz", (c) => c.text("ok\n"));

if (access) {
  app.use("*", async (c, next) => {
    let r: Awaited<ReturnType<AccessVerifier["verify"]>>;
    try {
      r = await access.verify(tokenFrom(c.req));
    } catch (e) {
      log("access check failed", { error: String(e) });
      return c.text("Access check unavailable\n", 503);
    }
    if (!r.ok) {
      log("access denied", { path: c.req.path, reason: r.reason, ip: c.req.header("x-forwarded-for") ?? "" });
      return c.text("Sign in through https://atlas.jupitertech.net (Cloudflare Access).\n", 401);
    }
    c.set("identity", r.id);
    await next();
  });
}

app.use("/api/*", compress());

app.get("/api/me", (c) => c.json({ email: c.get("identity")?.email ?? null }));

app.get("/api/home", async (c) => {
  c.header("Cache-Control", "no-store");
  return c.json(await cachedHome());
});

app.get("/api/updates", async (c) => {
  c.header("Cache-Control", "no-store");
  return c.json(await cachedUpdates());
});

for (const [path, read] of [["/api/hardware", hardware], ["/api/network", network], ["/api/data", data], ["/api/media", media], ["/api/compliance", compliance]] as const)
  app.get(path, async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await read());
  });

// The table's columns only (titles, sightings etc. come from the detail
// endpoint): keeps 17k rows at a few MB before gzip.
app.get("/api/security/findings", async (c) => {
  c.header("Cache-Control", "no-store");
  const rows = await cachedFindings();
  return c.json(
    rows.map((f) => ({
      id: f.id,
      vulnId: f.vulnId,
      severity: f.severity,
      score: f.score,
      pkgName: f.pkgName,
      image: f.image,
      fixedVersion: f.fixedVersion,
      kev: f.kev,
      epss: f.epss,
      exposure: f.exposure,
      workloads: f.workloads,
      priority: f.priority,
      dueAt: f.dueAt,
      overdueDays: f.overdueDays,
      ageDays: f.ageDays,
      group: f.group,
      hold: f.hold && { reason: f.hold.reason, until: f.hold.until, link: f.hold.link, reviewBy: f.hold.reviewBy },
    })),
  );
});

app.get("/api/security/summary", async (c) => {
  const rows = await cachedFindings();
  const count = (pred: (f: OpenFinding) => boolean) => rows.reduce((n, f) => n + (pred(f) ? 1 : 0), 0);
  const by = <K extends string>(key: (f: OpenFinding) => K) => {
    const out: Record<string, number> = {};
    for (const f of rows) out[key(f)] = (out[key(f)] ?? 0) + 1;
    return out;
  };
  const [policy, fresh] = await Promise.all([policySummary(pool), freshness(pool)]);
  return c.json({
    total: rows.length,
    byPriority: by((f) => f.priority),
    bySeverity: by((f) => f.severity),
    byExposure: by((f) => f.exposure),
    kev: count((f) => f.kev),
    kevRansomware: count((f) => f.kevRansomware),
    fixable: count((f) => f.fixedVersion !== ""),
    byGroup: by((f) => f.group),
    overdue: count((f) => (f.overdueDays ?? -1) > 0),
    dueSoon: count((f) => f.overdueDays !== null && f.overdueDays <= 0 && f.overdueDays > -7),
    overdueByPriority: by((f) => ((f.overdueDays ?? -1) > 0 ? f.priority : "_")),
    imagesWithP1P2: new Set(rows.filter((f) => f.priority === "P1" || f.priority === "P2").map((f) => f.image)).size,
    policy,
    freshness: fresh,
  });
});

app.get("/api/security/trend", async (c) => {
  const days = Math.min(Math.max(Number(c.req.query("days") ?? 30) || 30, 7), 90);
  const [points, live] = await Promise.all([trend(pool, days), liveSince(pool)]);
  return c.json({ points, liveSince: live });
});

app.get("/api/security/findings/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return c.json({ error: "bad id" }, 400);
  const d = await findingDetail(pool, id);
  if (!d) return c.json({ error: "not found" }, 404);
  const f = (await cachedFindings()).find((x) => x.id === id);
  const action = f ? { group: f.group, hold: f.hold, dueAt: f.dueAt, overdueDays: f.overdueDays } : null;
  return c.json({ ...d, action });
});

app.onError((e, c) => {
  log("request failed", { path: c.req.path, error: String(e) });
  return c.json({ error: "internal error" }, 500);
});

// The built UI, with index.html for client-side routes.
const webDir = resolve(process.env.WEB_DIR ?? "web/dist");
if (existsSync(webDir)) {
  app.use("/*", serveStatic({ root: webDir }));
  app.get("*", serveStatic({ path: `${webDir}/index.html` }));
}

serve({ fetch: app.fetch, hostname: host, port }, () => log("api listening", { host, port, web: existsSync(webDir), access: !!access }));

if (process.env.INTERNAL_PORT) {
  const internalPort = Number(process.env.INTERNAL_PORT);
  if (!Number.isInteger(internalPort) || internalPort === port) throw new Error("INTERNAL_PORT must be a port other than PORT");
  const internal = new Hono();
  internal.get("/internal/healthz", (c) => c.text("ok\n"));
  internal.get("/internal/top-findings", async (c) => {
    const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 10) || 10, 1), 25);
    c.header("Cache-Control", "no-store");
    return c.json({ items: topFindings(await cachedFindings(), limit) });
  });
  internal.notFound((c) => c.json({ error: "not found" }, 404));
  internal.onError((e, c) => {
    log("internal request failed", { path: c.req.path, error: String(e) });
    return c.json({ error: "internal error" }, 500);
  });
  serve({ fetch: internal.fetch, hostname: host, port: internalPort }, () => log("internal api listening", { host, port: internalPort }));
}
