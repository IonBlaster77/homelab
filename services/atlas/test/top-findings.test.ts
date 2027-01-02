// The Homepage "worst in the lab" list: ranking and row formatting (pure).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { disclosureUrl, topFindings, type OpenFinding } from "../src/api/security.ts";

let n = 0;
const finding = (o: Partial<OpenFinding>): OpenFinding => ({
  id: ++n,
  vulnId: `CVE-2026-${1000 + n}`,
  severity: "HIGH",
  score: 7.5,
  title: null,
  pkgName: "openssl",
  pkgType: "debian",
  image: "ghcr.io/acme/web",
  primaryLink: null,
  fixedVersion: "",
  scanners: "trivy",
  firstSeenAt: "2026-12-01T00:00:00.000Z",
  fixAvailableAt: null,
  fixInControlAt: null,
  kev: false,
  kevAddedAt: null,
  kevRansomware: false,
  epss: null,
  epssPercentile: null,
  exposure: "internal",
  workloads: ["demo/Deployment/web"],
  priority: "P4",
  slaDays: 30,
  group: "none",
  hold: null,
  dueAt: null,
  overdueDays: null,
  ageDays: 1,
  ...o,
});

describe("topFindings", () => {
  test("ranks by priority, then KEV, exposure, EPSS, severity", () => {
    const rows = [
      finding({ vulnId: "CVE-2026-1", priority: "P3", severity: "CRITICAL" }),
      finding({ vulnId: "CVE-2026-2", priority: "P2", exposure: "lan", epss: 0.5 }),
      finding({ vulnId: "CVE-2026-3", priority: "P2", exposure: "internet", epss: 0.01 }),
      finding({ vulnId: "CVE-2026-4", priority: "P1", kev: true, severity: "LOW" }),
      finding({ vulnId: "CVE-2026-5", priority: "P4", severity: "CRITICAL" }),
    ];
    assert.deepEqual(
      topFindings(rows, 10).map((t) => t.vulnId),
      ["CVE-2026-4", "CVE-2026-3", "CVE-2026-2", "CVE-2026-1", "CVE-2026-5"],
    );
    assert.equal(topFindings(rows, 2).length, 2);
  });

  test("one row per vulnerability + image, merging packages and workloads", () => {
    const rows = [
      finding({ vulnId: "CVE-2026-9", pkgName: "openssl", priority: "P2", workloads: ["media/Deployment/radarr"] }),
      finding({ vulnId: "CVE-2026-9", pkgName: "libssl3", priority: "P2", fixedVersion: "3.0.9", workloads: ["media/Deployment/sonarr"] }),
      finding({ vulnId: "CVE-2026-9", image: "ghcr.io/acme/other", priority: "P3" }),
    ];
    const top = topFindings(rows, 10);
    assert.equal(top.length, 2);
    assert.deepEqual(top[0]!.packages, ["libssl3", "openssl"]);
    assert.deepEqual(top[0]!.workloads, ["media/radarr", "media/sonarr"]);
    assert.equal(top[0]!.fixedVersion, "3.0.9");
    assert.equal(top[0]!.name, "P2 CVE-2026-9 · radarr +1");
  });

  test("label and link", () => {
    const [t] = topFindings(
      [finding({ vulnId: "CVE-2026-123158", priority: "P1", kev: true, epss: 0.89631, exposure: "internet", workloads: ["hermes/Deployment/hermes"] })],
      1,
    );
    assert.equal(t!.name, "P1 CVE-2026-123158 · hermes");
    assert.equal(t!.label, "KEV · EPSS 90% · internet · no fix");
    assert.equal(t!.url, "https://nvd.nist.gov/vuln/detail/CVE-2026-123158");
  });

  test("falls back to the image name when nothing runs it", () => {
    const [t] = topFindings([finding({ vulnId: "CVE-2026-7", workloads: [], image: "docker.io/library/nginx" })], 1);
    assert.equal(t!.name, "P4 CVE-2026-7 · nginx");
  });
});

describe("disclosureUrl", () => {
  test("NVD for CVEs, GitHub for GHSAs, Trivy's link otherwise", () => {
    assert.equal(disclosureUrl("CVE-2024-3094", null), "https://nvd.nist.gov/vuln/detail/CVE-2024-3094");
    assert.equal(disclosureUrl("GHSA-jfh8-c2jp-5v3q", null), "https://github.com/advisories/GHSA-jfh8-c2jp-5v3q");
    assert.equal(disclosureUrl("DLA-1234-1", "https://avd.aquasec.com/x"), "https://avd.aquasec.com/x");
    assert.equal(disclosureUrl("weird", null), "");
  });
});
