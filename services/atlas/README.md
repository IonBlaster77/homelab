# Atlas (code)

TypeScript, run directly by Node 26 (type stripping, no build step).
Deployment and operations: [`kubernetes/apps/ops/atlas/`](../../kubernetes/apps/ops/atlas/README.md).

```
src/db/schema.ts          tables (Drizzle); the source of truth
src/db/migrations/        generated SQL, applied by the collector on start
src/db/client.ts          connect + migrate
src/collector/main.ts     loop, /healthz, /metrics, first-run backfill
src/collector/k8s.ts      Kubernetes list calls (no client library)
src/collector/prom.ts     Prometheus queries
src/collector/snapshot.ts reports -> current findings (pure, unit-tested)
src/collector/apply.ts    snapshot -> database changes + events
src/collector/backfill.ts history import from Prometheus
src/collector/policy-snapshot.ts  Kyverno PolicyReports -> violations per workload (pure, unit-tested)
src/collector/policy-apply.ts     policy snapshot -> database changes + events
src/collector/rules.ts     Kyverno's rules and exceptions -> source_snapshots (Compliance page)
src/collector/github.ts    our updates on GitHub -> source_snapshots (Updates page)
src/collector/history.ts   lines for the charts, from Prometheus -> source_snapshots (Hardware, Network, Compliance)
src/collector/nas.ts       the NAS's folders and disks -> source_snapshots (Hardware page)
src/collector/media.ts     what the media apps say -> source_snapshots (Media page)
src/collector/intel.ts     CISA KEV + FIRST EPSS -> vuln_intel, kev_listed events
src/collector/exposure.ts  HTTPRoutes, tunnel rules, LoadBalancers + public DNS -> workload_exposure
src/collector/priority.ts  P1-P4 rule and SLA days (pure), open-finding counts
test/                     node:test against PGlite (real Postgres, in-process)
src/api/main.ts           API + web server (Hono): read-only GET routes, strict CSP, serves web/dist
src/api/home.ts           the start page: Prometheus queries, status and "needs a look" rules (pure, unit-tested)
src/api/start-page.ts     its settings file (apps, groups, favourites), strictly checked
src/api/security.ts       Security tab queries (priority from collector/priority.ts)
web/src/lib/findings.ts   Security page rules: one row per flaw, "Patch these first", "Highest risk" (pure, unit-tested)
web/src/lib/home.ts       start page rules: headline, search, links (pure, unit-tested)
web/public/icons/         app logos, 96 px, from homarr-labs/dashboard-icons (Apache-2.0)
web/                      UI: Vite + React + Tailwind, TanStack Router/Query/Virtual, ECharts
```

## UI prototype (not deployed yet)

The Security tab runs locally against the **read-only replica**. Every API
session is also `default_transaction_read_only`, so it can't write. No login
yet: it binds to 127.0.0.1 until Authentik OIDC lands.

```bash
kubectl -n atlas port-forward svc/atlas-db-ro 15432:5432   # loop it: kubectl exits when Postgres closes a connection
kubectl -n atlas get secret atlas-db-app -o jsonpath='{.data.password}' | base64 -d > /tmp/atlas-db.pass   # never print it
DATABASE_URL=postgres://atlas@127.0.0.1:15432/atlas DB_PASSWORD_FILE=/tmp/atlas-db.pass \
  node --watch src/api/main.ts                       # API on 127.0.0.1:8081
cd web && npm ci && npm run dev                      # UI on 127.0.0.1:5173, proxies /api
# or: cd web && npm run build, then open http://127.0.0.1:8081 (the API serves it with the CSP)
```

Before it's deployed: its own read-only DB role (not the `atlas` owner),
Authentik OIDC with group -> role mapping, an image that includes web/dist,
and verifying the CNPG CA instead of `rejectUnauthorized: false`.

## Working on it

```bash
npm ci --ignore-scripts
npm run typecheck
npm test
npm run db:generate   # after changing src/db/schema.ts
```

Run the collector locally against the cluster:

```bash
kubectl proxy &                                   # Kubernetes API on :8001
kubectl -n monitoring port-forward svc/monitoring-kube-prometheus-prometheus 19090:9090 &
KUBE_API=http://127.0.0.1:8001 PROM_URL=http://127.0.0.1:19090 \
  DATABASE_URL=postgres://... npm run collector
```

Node 22 needs `--experimental-strip-types` to run the sources; Node 24+ doesn't.
