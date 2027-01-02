// The Security page's rules: one row per flaw, and the two image lists (pure).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FindingRow } from "../web/src/lib/api.ts";
import { byRisk, groupFlaws, highestRisk, patchFirst } from "../web/src/lib/findings.ts";

let id = 0;
const row = (o: Partial<FindingRow> = {}): FindingRow => ({
  id: ++id,
  vulnId: "CVE-1",
  severity: "HIGH",
  score: 7.5,
  pkgName: "openssl",
  image: "reg/a",
  fixedVersion: "",
  scanners: "trivy",
  kev: false,
  epss: 0.001,
  exposure: "internal",
  workloads: ["ns/Deployment/a"],
  priority: "P4",
  dueAt: null,
  overdueDays: null,
  ageDays: 3,
  group: "none",
  hold: null,
  ...o,
});

test("one row per flaw: the worst of each value, and no finding lost", () => {
  const rows = [
    row({ image: "reg/a", pkgName: "libssl3" }),
    row({ image: "reg/a", pkgName: "openssl" }),
    row({ image: "reg/b", severity: "CRITICAL", priority: "P2", exposure: "internet", ageDays: 9, workloads: ["ns/Deployment/b"] }),
    row({ image: "reg/c", group: "rebuild", fixedVersion: "3.1", overdueDays: -12 }),
    row({ vulnId: "CVE-2" }),
  ];
  const flaws = groupFlaws(rows);
  assert.equal(flaws.length, 2);
  const f = flaws.find((x) => x.vulnId === "CVE-1")!;
  assert.deepEqual([f.priority, f.severity, f.exposure, f.ageDays, f.overdueDays], ["P2", "CRITICAL", "internet", 9, -12]);
  assert.deepEqual([f.group, f.groupImages, f.fixedVersions], ["rebuild", 1, ["3.1"]]);
  // What we can fix comes first, then by risk.
  assert.deepEqual(f.images.map((i) => i.image), ["reg/c", "reg/b", "reg/a"]);
  assert.deepEqual(f.images[2]!.packages, ["libssl3", "openssl"]);
  assert.deepEqual(f.workloads, ["ns/Deployment/a", "ns/Deployment/b"]);
  assert.equal(flaws.reduce((n, x) => n + x.images.reduce((m, i) => m + i.packages.length, 0), 0), rows.length);
});

test("a known-exploited flaw is marked and sorted first", () => {
  const rows = [row({ vulnId: "CVE-9", priority: "P2", epss: 0.9 }), row({ vulnId: "CVE-K", priority: "P1", kev: true, epss: null }), row({ vulnId: "CVE-K", image: "reg/b" })];
  const flaws = groupFlaws(rows).sort(byRisk);
  assert.equal(flaws[0]!.vulnId, "CVE-K");
  assert.equal(flaws[0]!.kev, true);
});

test("patch these first: only what we can fix, overdue, then risk, then severity", () => {
  const list = patchFirst([
    row({ image: "reg/nofix", priority: "P1" }),
    row({ image: "reg/held", priority: "P1", group: "waiting" }),
    row({ image: "reg/p4", group: "rebuild", overdueDays: -30, severity: "LOW" }),
    row({ image: "reg/p4high", group: "rebuild", overdueDays: -30 }),
    row({ image: "reg/p3", group: "update", priority: "P3", overdueDays: -5 }),
    row({ image: "reg/p3", priority: "P2" }),
    row({ image: "reg/late", group: "rebuild", overdueDays: 2, severity: "LOW" }),
  ]);
  assert.deepEqual(list.map((i) => i.image), ["reg/late", "reg/p3", "reg/p4high", "reg/p4"]);
  // reg/p3's unfixable P2 doesn't count here.
  assert.deepEqual(list[1], { image: "reg/p3", by: { P1: 0, P2: 0, P3: 1, P4: 0 }, severe: 1, internet: false, canFix: 1, overdue: 0, daysLeft: 5, group: "update" });
  assert.equal(list[0]!.daysLeft, -2);
});

test("highest risk: P1, P2, P3 whether or not a fix exists; backlog left out", () => {
  const list = highestRisk([
    row({ image: "reg/two", priority: "P2" }),
    row({ image: "reg/two", priority: "P2" }),
    row({ image: "reg/one", priority: "P1" }),
    row({ image: "reg/mixed", priority: "P3" }),
    row({ image: "reg/mixed", priority: "P3", group: "rebuild" }),
    row({ image: "reg/backlog" }),
  ]);
  assert.deepEqual(list.map((i) => [i.image, i.group, i.canFix]), [
    ["reg/one", "none", 0],
    ["reg/two", "none", 0],
    ["reg/mixed", "rebuild", 1],
  ]);
});
