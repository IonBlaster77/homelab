// Prometheus instant queries (the HTTP API). PROM_URL defaults to the
// in-cluster Service; for local runs use a port-forward.
const PROM = process.env.PROM_URL ?? "http://monitoring-kube-prometheus-prometheus.monitoring.svc:9090";

export interface Sample {
  metric: Record<string, string>;
  value: [number, string];
}

export async function query(expr: string, timeoutMs = 120_000): Promise<Sample[]> {
  const url = new URL(PROM + "/api/v1/query");
  url.searchParams.set("query", expr);
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Prometheus query failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  const body = (await res.json()) as { status: string; data: { result: Sample[] }; error?: string };
  if (body.status !== "success") throw new Error(`Prometheus query failed: ${body.error}`);
  return body.data.result;
}

export interface Series {
  metric: Record<string, string>;
  values: [number, string][];
}

/** Only for the collector: the web pods' network policy blocks it. */
export async function queryRange(expr: string, start: number, end: number, step: number, timeoutMs = 30_000): Promise<Series[]> {
  const url = new URL(PROM + "/api/v1/query_range");
  for (const [k, v] of Object.entries({ query: expr, start, end, step })) url.searchParams.set(k, String(v));
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Prometheus range query failed: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  return ((await res.json()) as { data: { result: Series[] } }).data.result;
}

/** Every active alert with its texts, which the ALERTS metric leaves out. */
export async function activeAlerts<T>(timeoutMs: number): Promise<T[]> {
  const res = await fetch(PROM + "/api/v1/alerts", { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`Prometheus alerts failed: HTTP ${res.status}`);
  return ((await res.json()) as { data: { alerts: T[] } }).data.alerts;
}

/** Trivy sometimes sends the tag as a full reference (docker.io/x/y:1.2.3). */
export const cleanTag = (tag: string) => tag.slice(tag.lastIndexOf(":") + 1);

export interface ImageUpdates {
  /** A newer same-line tag exists. */
  withUpdate: Set<string>;
  /** Checked, and already the newest. Images whose check failed are in neither. */
  upToDate: Set<string>;
}

/**
 * Which image tags have a newer same-line tag in their registry, from
 * image-update-exporter (kubernetes/platform/observability/monitoring).
 * Keys are `registry/repository:tag`.
 */
export function splitUpdates(rows: Sample[]): ImageUpdates {
  const out: ImageUpdates = { withUpdate: new Set(), upToDate: new Set() };
  for (const r of rows) {
    const key = `${r.metric.image_registry}/${r.metric.image_repository}:${cleanTag(r.metric.image_tag ?? "")}`;
    if (r.value[1] === "1") out.withUpdate.add(key);
    else if (r.value[1] === "0") out.upToDate.add(key);
  }
  return out;
}

export const imageUpdates = async (): Promise<ImageUpdates> => splitUpdates(await query("image_update_available"));
