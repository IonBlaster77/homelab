// "No report" is not "no flaws". Trivy Operator deletes a report when it is
// 24 h old and only then starts the next scan, and a new version of a workload
// has none until its first scan. Reading that gap as "fixed" closed flaws and
// reopened them a run or more later (~6,000 flaws on 2026-12-28). So a flaw is
// kept open while a workload it was seen in still exists and has no report.
import type { MetadataOnly, ReplicaSet } from "./k8s.ts";
import { workloadResolver } from "./policy-snapshot.ts";
import type { Snapshot } from "./snapshot.ts";

export interface WorkloadRef {
  namespace: string;
  workloadKind: string;
  workloadName: string;
}
export interface ContainerRef extends WorkloadRef {
  container: string;
}

export const workloadKey = (w: WorkloadRef) => `${w.namespace}|${w.workloadKind}|${w.workloadName}`;
export const containerKey = (c: ContainerRef) => `${workloadKey(c)}|${c.container}`;

/**
 * Every workload that exists and runs something, named as the reports name
 * them: Deployment (from a ReplicaSet with replicas), StatefulSet, DaemonSet,
 * CronJob, Job, and plain or operator-owned Pods (databases) by pod name.
 */
export function runningWorkloads(
  pods: MetadataOnly[],
  replicaSets: ReplicaSet[],
  jobs: MetadataOnly[],
  cronJobs: MetadataOnly[],
): Set<string> {
  const resolve = workloadResolver(pods, replicaSets, jobs);
  const out = new Set<string>();
  const add = (namespace: string | undefined, kind: string, name: string) => {
    out.add(workloadKey({ namespace: namespace ?? "", workloadKind: kind, workloadName: name }));
    const w = resolve({ namespace, kind, name });
    if (w) out.add(workloadKey({ namespace: w.namespace, workloadKind: w.kind, workloadName: w.name }));
  };
  for (const r of replicaSets) if ((r.spec?.replicas ?? 0) > 0) add(r.metadata.namespace, "ReplicaSet", r.metadata.name);
  for (const p of pods) add(p.metadata.namespace, "Pod", p.metadata.name);
  for (const j of jobs) add(j.metadata.namespace, "Job", j.metadata.name);
  for (const c of cronJobs) add(c.metadata.namespace, "CronJob", c.metadata.name);
  return out;
}

/**
 * How long one container may lack a report while others of its workload have
 * one. That is either a scan under way, or a container that was removed from
 * the workload for good; the reports don't say which.
 */
export const PARTIAL_WAIT_MS = 2 * 3_600_000;

/**
 * Is this container's report missing because a scan is still to come?
 * @param since when each container was first found missing. Kept between runs
 *              by the caller (in memory: after a restart the wait starts again).
 */
export function awaitingScan(
  running: Set<string>,
  snap: Pick<Snapshot, "reported">,
  since: Map<string, number>,
  now: Date,
): (c: ContainerRef) => boolean {
  const withReport = new Set([...snap.reported].map((k) => k.slice(0, k.lastIndexOf("|"))));
  for (const k of since.keys()) if (snap.reported.has(k) || !running.has(k.slice(0, k.lastIndexOf("|")))) since.delete(k);
  return (c) => {
    const w = workloadKey(c);
    const k = containerKey(c);
    if (!running.has(w) || snap.reported.has(k)) return false;
    if (!withReport.has(w)) return true;
    const from = since.get(k) ?? now.getTime();
    since.set(k, from);
    return now.getTime() - from < PARTIAL_WAIT_MS;
  };
}
