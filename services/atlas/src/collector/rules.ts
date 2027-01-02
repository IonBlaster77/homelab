// Kyverno's rules and their approved exceptions, for the Compliance page: what
// each rule is about and whether it blocks a change or only reports. Results
// don't say that, so the collector reads the rules themselves and saves one
// row (source_snapshots, "rules").
import { sourceSnapshots } from "../db/schema.ts";
import type { DB } from "./apply.ts";
import { listPolicyExceptions, listValidatingPolicies, type PolicyException, type ValidatingPolicy } from "./k8s.ts";

export const RULES = "rules";

export interface SavedRule {
  id: string;
  title: string;
  area: string;
  about: string;
  blocks: boolean;
}
export interface SavedException {
  name: string;
  reason: string;
  /** YYYY-MM-DD */
  expires: string | null;
  rules: string[];
}
export interface SavedRules {
  rules: SavedRule[];
  exceptions: SavedException[];
}

const KYVERNO = "policies.kyverno.io";

export function toRules(policies: ValidatingPolicy[], exceptions: PolicyException[]): SavedRules {
  return {
    rules: policies.map((p) => {
      const a = p.metadata.annotations ?? {};
      return {
        id: p.metadata.name,
        title: a[`${KYVERNO}/title`] ?? p.metadata.name,
        area: a[`${KYVERNO}/category`] ?? "",
        about: a[`${KYVERNO}/description`] ?? "",
        // Without actions Kyverno denies.
        blocks: (p.spec?.validationActions ?? ["Deny"]).includes("Deny"),
      };
    }),
    exceptions: exceptions.map((e) => {
      const a = e.metadata.annotations ?? {};
      return { name: e.metadata.name, reason: a["homelab/reason"] ?? "", expires: a["homelab/expires"] ?? null, rules: (e.spec?.policyRefs ?? []).map((r) => r.name) };
    }),
  };
}

export async function collectRules(db: DB, now: Date, read = () => Promise.all([listValidatingPolicies(), listPolicyExceptions()])) {
  const data = toRules(...(await read()));
  if (!data.rules.length) throw new Error("the cluster returned no rules");
  await db
    .insert(sourceSnapshots)
    .values({ name: RULES, data, fetchedAt: now })
    .onConflictDoUpdate({ target: sourceSnapshots.name, set: { data, fetchedAt: now } });
  return { rules: data.rules.length, blocking: data.rules.filter((r) => r.blocks).length, exceptions: data.exceptions.length };
}
