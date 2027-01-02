"""Check every running image's package list with Grype too, and send Atlas the
result. A second opinion: Grype has its own flaw database, so it knows some
updates Trivy doesn't, and keeps going when Trivy's database stops moving.

Reads the lists recheck.py already made, so it pulls no image. Atlas merges the
result with Trivy's (services/atlas/src/collector/grype.ts). Nothing is written
to the cluster's own database, and Trivy's reports aren't touched.
Stdlib only. Docs: README.md, "Grype, the second scanner".
"""
import gzip, importlib.util, json, os, pathlib, re, subprocess, sys, time
import urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

# The reports, lists and ignore rules are read by recheck.py's own code.
_spec = importlib.util.spec_from_file_location("recheck", pathlib.Path(__file__).with_name("recheck.py"))
recheck = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(recheck)
log, TMP = recheck.log, recheck.TMP

GRYPE = os.environ.get("GRYPE_BIN", "/grype/grype")
SEND_TO = os.environ.get("ATLAS_URL", "")
WORKERS = int(os.environ.get("WORKERS", "2"))
ENV = {**os.environ, "GRYPE_DB_CACHE_DIR": str(TMP / "grype-db"), "GRYPE_CHECK_FOR_APP_UPDATE": "false",
       "TMPDIR": str(TMP), "GRYPE_DB_AUTO_UPDATE": "false"}
SEVERITY = {"critical": "CRITICAL", "high": "HIGH", "medium": "MEDIUM", "low": "LOW", "negligible": "LOW"}


def grype(*args, timeout):
    p = subprocess.run([GRYPE, *args], capture_output=True, text=True, timeout=timeout, env=ENV)
    if p.returncode:
        raise RuntimeError((p.stderr.strip().splitlines() or ["no output"])[-1][-400:])
    return p.stdout


def enrich(sbom):
    """Trivy notes a package's source package in its own properties. Grype looks
    for it in other fields, and without it misses most Linux package flaws."""
    for c in sbom.get("components", []):
        p = {x["name"]: x.get("value", "") for x in c.get("properties", [])}
        get = lambda k: p.get("aquasecurity:trivy:Src" + k, "")
        kind, src = c.get("purl", "")[4:7], get("Name")
        if not src or not c["purl"].startswith(("pkg:deb/", "pkg:apk/", "pkg:rpm/")):
            continue
        version, release, epoch = get("Version"), get("Release"), get("Epoch")
        full = (epoch + ":" if epoch not in ("", "0") else "") + version + ("-" + release if release else "")
        rpm = f"{src}-{version}-{release}.src.rpm"
        up = {"rpm": rpm, "deb": f"{src}@{full}", "apk": src}[kind]
        base, _, frag = c["purl"].partition("#")
        c["purl"] = (base + ("&" if "?" in base else "?") + "upstream=" + urllib.parse.quote(up, safe="")
                     + ("#" + frag if frag else ""))
        extra = {"syft:package:type": kind,
                 "syft:package:metadataType": {"deb": "dpkg-db-entry", "apk": "apk-db-entry", "rpm": "rpm-db-entry"}[kind]}
        extra |= {"deb": {"syft:metadata:source": src, "syft:metadata:sourceVersion": full},
                  "apk": {"syft:metadata:originPackage": src}, "rpm": {"syft:metadata:sourceRpm": rpm}}[kind]
        c.setdefault("properties", []).extend({"name": k, "value": v} for k, v in extra.items())
    return sbom


def rpm_compare(a, b):
    """-1, 0 or 1, in rpm's order. The epoch is dropped: the two sides don't
    always both give it."""
    parts = lambda s: re.findall(r"\d+|[a-zA-Z]+|~|\^", s)
    a, b = (re.sub(r"^v?(\d+:)?", "", x) for x in (a, b))
    for x, y in zip((a.split("-", 1) + [""])[:2], (b.split("-", 1) + [""])[:2]):
        p, q = parts(x), parts(y)
        for i in range(max(len(p), len(q))):
            if i >= len(p):
                return 1 if q[i] == "~" else -1
            if i >= len(q):
                return -1 if p[i] == "~" else 1
            u, v = p[i], q[i]
            if u == v:
                continue
            if "~" in (u, v):
                return -1 if u == "~" else 1
            if u.isdigit() and v.isdigit():
                if int(u) != int(v):
                    return 1 if int(u) > int(v) else -1
            elif u.isdigit() != v.isdigit():
                return 1 if u.isdigit() else -1
            else:
                return 1 if u > v else -1
    return 0


def normalise(matches, tally):
    """Grype's matches as one small record per flaw and package. Dropped: a
    package without a version (Grype then matches every flaw it ever had) and a
    Photon or Red Hat flaw whose fix is what's installed already."""
    out = {}
    for m in matches:
        v, a = m["vulnerability"], m["artifact"]
        if a["version"] in ("", "(devel)", "UNKNOWN"):
            tally["no version"] = tally.get("no version", 0) + 1
            continue
        fixes = [x.removeprefix("0:") for x in v["fix"].get("versions") or []] if v["fix"]["state"] == "fixed" else []
        if a["type"] == "rpm" and any(rpm_compare(a["version"], x) >= 0 for x in fixes):
            tally["already fixed"] = tally.get("already fixed", 0) + 1
            continue
        related = m.get("relatedVulnerabilities") or []
        names = {v["id"], *(r["id"] for r in related)}
        # One name for a flaw: its CVE where it has one, as Trivy does.
        cves = sorted(n for n in names if n.startswith("CVE-"))
        name = v["id"] if v["id"].startswith("CVE-") or len(cves) != 1 else cves[0]
        key = (name, a["name"], a["version"])
        f = out.setdefault(key, {
            "id": name, "aliases": [], "pkg": a["name"], "version": a["version"],
            "type": (a.get("purl") or "pkg:/")[4:].split("/")[0],
            "severity": "UNKNOWN", "fix": [], "score": None, "title": "", "link": v.get("dataSource") or ""})
        f["aliases"] = sorted({*f["aliases"], *names} - {name})
        f["fix"] = list(dict.fromkeys([*f["fix"], *fixes]))
        if f["severity"] == "UNKNOWN":
            f["severity"] = SEVERITY.get((v.get("severity") or "").lower(), "UNKNOWN")
        text = next((x["description"] for x in (v, *related) if x.get("description")), "")
        # Only what can be fixed gets its own line in Atlas.
        if f["fix"] and not f["title"]:
            f["title"] = " ".join(text.split())[:200]
        scores = [c["metrics"]["baseScore"] for x in (v, *related) for c in x.get("cvss") or [] if c.get("metrics")]
        f["score"] = max([s for s in [f["score"], *scores] if s is not None], default=None)
    return [{**f, "fix": ", ".join(f["fix"])} for f in out.values()]


def apply_rules(found, policy, name):
    """Our ignore rules, run by Trivy itself on Grype's result."""
    if not policy or not found:
        return found
    src, dst = TMP / f"{name}.in.json", TMP / f"{name}.out.json"
    src.write_text(json.dumps({"SchemaVersion": 2, "ArtifactName": "grype", "ArtifactType": "cyclonedx", "Results": [{
        "Target": "grype", "Class": "lang-pkgs", "Vulnerabilities": [
            {"VulnerabilityID": f["id"], "PkgID": str(i), "PkgName": f["pkg"], "InstalledVersion": f["version"],
             "Severity": f["severity"], **({"FixedVersion": f["fix"]} if f["fix"] else {})}
            for i, f in enumerate(found)]}]}))
    recheck.trivy("convert", "--quiet", "--format", "json", "--ignore-policy", str(recheck.CONFIG / policy),
                  "--output", str(dst), str(src), timeout=120)
    kept = {int(v["PkgID"]) for r in json.loads(dst.read_text()).get("Results") or [] for v in r.get("Vulnerabilities") or []}
    src.unlink(), dst.unlink()
    return [f for i, f in enumerate(found) if i in kept]


def scan(digest, policies):
    """{policy: what Grype finds in this image under that policy}, and a tally."""
    name, tally = digest.removeprefix("sha256:"), {}
    src = TMP / f"{name}.cdx.json"
    src.write_text(json.dumps(enrich(json.loads(gzip.decompress(recheck.list_path(digest).read_bytes())))))
    try:
        found = normalise(json.loads(grype(f"sbom:{src}", "-o", "json", "-q", timeout=300))["matches"], tally)
    finally:
        src.unlink()
    out = {p: apply_rules(found, p, name) for p in policies}
    tally["our ignore rules"] = len(found) - min(map(len, out.values()))
    return out, tally


def send(result):
    req = urllib.request.Request(SEND_TO, json.dumps(result).encode(), {"Content-Type": "application/json"}, method="PUT")
    with urllib.request.urlopen(req, timeout=60) as r:
        log(f"sent to Atlas: {r.read().decode().strip()}")


def main():
    t = time.monotonic()
    grype("db", "update", timeout=600)
    db = json.loads(grype("db", "status", "-o", "json", timeout=60))
    age = (datetime.now(timezone.utc) - recheck.when(db["built"])).total_seconds() / 3600
    log(f"database: built {age:.1f} h ago, ready after {time.monotonic() - t:.0f} s")

    stopped = recheck.stopped_versions()
    images = {}  # digest -> policy -> the workloads that run it under that policy
    for r in recheck.read_reports():
        if (r["ns"], r["kind"], r["workload"]) not in stopped:
            policy = recheck.policy_for(r["ns"], r["workload"])
            images.setdefault(r["digest"], {}).setdefault(policy, set()).add(f'{r["ns"]}/{r["workload"]}')
    ready = {d: p for d, p in images.items() if recheck.list_path(d).exists()}
    log(f"{len(images)} running images, {len(images) - len(ready)} without a package list yet")

    out, failed, total, t = [], 0, {}, time.monotonic()
    with ThreadPoolExecutor(WORKERS) as pool:
        for digest, job in [(d, pool.submit(scan, d, p)) for d, p in ready.items()]:
            try:
                found, tally = job.result()
            except (RuntimeError, subprocess.TimeoutExpired, ValueError, KeyError) as e:
                failed += 1
                log(f"WARN Grype failed for {digest[:19]} ({sorted(next(iter(ready[digest].values())))[0]}): {e}")
                continue
            for k, n in tally.items():
                total[k] = total.get(k, 0) + n
            out += [{"digest": digest, "workloads": sorted(ready[digest][p]), "found": f} for p, f in found.items()]
    log(f"checked {len(ready) - failed} images in {time.monotonic() - t:.0f} s, {failed} failed: "
        f"{sum(len(i['found']) for i in out)} flaws; left out: " + (", ".join(f"{n} {k}" for k, n in total.items()) or "none"))
    if not out:
        sys.exit("nothing checked: Atlas keeps the last result")
    result = {"databaseBuilt": db["built"], "version": json.loads(grype("version", "-o", "json", timeout=60))["version"],
              "running": len(images), "failed": len(images) - len(ready) + failed, "images": out}
    if SEND_TO:
        send(result)
    else:
        (TMP / "result.json").write_text(json.dumps(result))
    if failed > len(ready) / 5:
        sys.exit("more than a fifth of the images failed")


if __name__ == "__main__":
    main()
