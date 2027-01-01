"""Keep a package list (SBOM) per running image and recheck them all.

A list only depends on the image digest, so it is made once. Rechecking one
takes under a second and pulls nothing, which makes it cheap to ask "would a
rescan of this image find anything else?" as soon as Trivy's database changes.

REPORT-ONLY: logs the differences with the operator's VulnerabilityReports and
changes nothing in the cluster. Stdlib only. Docs: README.md, "Package lists".
"""
import fnmatch, gzip, json, os, pathlib, re, ssl, subprocess, sys, time
import urllib.parse, urllib.request
from datetime import datetime, timezone

API = os.environ.get("K8S_API", "https://kubernetes.default.svc")
SERVER = os.environ["TRIVY_SERVER"]
TRIVY = os.environ.get("TRIVY_BIN", "/trivy/usr/local/bin/trivy")
CONFIG = pathlib.Path(os.environ.get("CONFIG_DIR", "/config"))
DATA = pathlib.Path(os.environ.get("DATA_DIR", "/data"))
TMP = pathlib.Path(os.environ.get("TMP_DIR", "/tmp"))
# No new list is started after this long, so a run ends before the hourly
# storage backup. What's left is done by the next runs.
BUILD_SECONDS = int(os.environ.get("BUILD_SECONDS", "1500"))
KEEP_DAYS = 14
SA = pathlib.Path("/var/run/secrets/kubernetes.io/serviceaccount")
START = time.monotonic()


def log(msg):
    print(msg, flush=True)


def get(url, token=False):
    req, ctx = urllib.request.Request(url), None
    if token and (SA / "token").exists():
        req.add_header("Authorization", "Bearer " + (SA / "token").read_text())
        ctx = ssl.create_default_context(cafile=str(SA / "ca.crt"))
    with urllib.request.urlopen(req, timeout=60, context=ctx) as r:
        return json.load(r)


def when(ts):
    # Trivy writes nanoseconds; seconds are enough here.
    return datetime.fromisoformat(ts[:19]).replace(tzinfo=timezone.utc)


def read_reports():
    """One small record per VulnerabilityReport. Paged: they're ~50 MB."""
    out, cont = [], ""
    while True:
        q = urllib.parse.urlencode({"limit": 20, "continue": cont})
        page = get(f"{API}/apis/aquasecurity.github.io/v1alpha1/vulnerabilityreports?{q}", token=True)
        for it in page["items"]:
            r, labels = it["report"], it["metadata"].get("labels", {})
            art = r["artifact"]
            if not art.get("digest"):
                continue
            out.append({
                "name": it["metadata"]["namespace"] + "/" + it["metadata"]["name"],
                "ns": it["metadata"]["namespace"],
                "workload": labels.get("trivy-operator.resource.name", ""),
                "image": f'{r["registry"]["server"]}/{art["repository"]}',
                "digest": art["digest"],
                "at": when(r["updateTimestamp"]),
                "found": {(v["vulnerabilityID"], v["resource"], v["installedVersion"], v.get("fixedVersion") or "")
                          for v in r.get("vulnerabilities") or []},
            })
        cont = page["metadata"].get("continue")
        if not cont:
            return out


def mirrored(image):
    """Same Harbor mirrors as the scan jobs (trivy.registry.mirror)."""
    for f in CONFIG.glob("trivy.registry.mirror.*"):
        host = f.name.removeprefix("trivy.registry.mirror.")
        if image.startswith(host + "/"):
            return f.read_text().strip() + image[len(host):]
    return image


def policy_for(ns, workload):
    """Which ignore rules apply: same order and wildcards as the operator's
    FindIgnorePolicyKey, so a list is filtered like the real scan."""
    base = "trivy.ignorePolicy"
    names = sorted(f.name for f in CONFIG.glob(base + "*"))
    for want in (f"{base}.{ns}.{workload}", f"{base}.{ns}", base):
        for n in names:
            if fnmatch.fnmatchcase(want, base + n[len(base):].replace(".", "*")):
                return n
    return ""


def trivy(*args, timeout):
    p = subprocess.run([TRIVY, *args], capture_output=True, text=True, timeout=timeout,
                       env={**os.environ, "TRIVY_CACHE_DIR": str(TMP / "cache"), "TMPDIR": str(TMP)})
    if p.returncode:
        lines = p.stderr.strip().splitlines() or ["no output"]
        raise RuntimeError(lines[-1][-400:])


def list_path(digest):
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        raise ValueError(f"unexpected digest {digest!r}")
    return DATA / "lists" / (digest.removeprefix("sha256:") + ".cdx.json.gz")


def build(image, digest):
    raw, dest = TMP / "new.json", list_path(digest)
    trivy("image", "--quiet", "--image-src", "remote", "--format", "cyclonedx", "--parallel", "1",
          "--skip-java-db-update", "--skip-version-check", "--timeout", "10m",
          "--output", str(raw), f"{mirrored(image)}@{digest}", timeout=660)
    part = dest.with_suffix(".part")
    part.write_bytes(gzip.compress(raw.read_bytes(), mtime=0))
    part.rename(dest)  # never leaves half a list behind
    raw.unlink()


def recheck(digest, policy):
    src, res = TMP / "list.json", TMP / "result.json"
    src.write_bytes(gzip.decompress(list_path(digest).read_bytes()))
    args = ["sbom", "--quiet", "--server", SERVER, "--skip-version-check", "--format", "json", "--output", str(res)]
    if (CONFIG / "trivy.configFile").exists():
        args += ["--config", str(CONFIG_YAML)]
    if policy:
        args += ["--ignore-policy", str(CONFIG / policy)]
    trivy(*args, str(src), timeout=120)
    found = set()
    for r in json.loads(res.read_text()).get("Results") or []:
        for v in r.get("Vulnerabilities") or []:
            found.add((v["VulnerabilityID"], v["PkgName"], v.get("InstalledVersion", ""), v.get("FixedVersion") or ""))
    return found


def main():
    (DATA / "lists").mkdir(parents=True, exist_ok=True)
    if (CONFIG / "trivy.configFile").exists():
        # Trivy picks the format from the extension.
        CONFIG_YAML.write_text((CONFIG / "trivy.configFile").read_text())
    db = get(SERVER + "/version")["VulnerabilityDB"]
    downloaded = when(db["DownloadedAt"])
    age = (datetime.now(timezone.utc) - when(db["UpdatedAt"])).total_seconds() / 3600
    log(f"database: built {age:.1f} h ago")

    reports = read_reports()
    images = {r["digest"]: r["image"] for r in reports}
    for d in images:
        if list_path(d).exists():
            os.utime(list_path(d))  # still in use
    missing = [d for d in images if not list_path(d).exists()]
    log(f"{len(reports)} reports, {len(images)} images, {len(missing)} without a package list")

    built = failed = 0
    for d in missing:
        if time.monotonic() - START > BUILD_SECONDS:
            break
        t = time.monotonic()
        try:
            build(images[d], d)
            built += 1
            log(f"list made: {images[d]} ({time.monotonic() - t:.0f} s)")
        except (RuntimeError, subprocess.TimeoutExpired) as e:
            failed += 1
            log(f"WARN no list for {images[d]}@{d[:19]}: {e}")

    # A report newer than the database must match; an older one may differ,
    # and that difference is what a rescan would bring in.
    cache, tally = {}, {"same": 0, "differs, report older than database": 0, "MISMATCH, same database": 0}
    errors, t = 0, time.monotonic()
    for r in reports:
        key = (r["digest"], policy_for(r["ns"], r["workload"]))
        if not list_path(r["digest"]).exists():
            continue
        if key not in cache:
            try:
                cache[key] = recheck(*key)
            except (RuntimeError, subprocess.TimeoutExpired) as e:
                errors += 1
                cache[key] = None
                log(f"WARN recheck failed for {r['image']}: {e}")
        now = cache[key]
        if now is None:
            continue
        if now == r["found"]:
            tally["same"] += 1
            continue
        kind = "MISMATCH, same database" if r["at"] > downloaded else "differs, report older than database"
        tally[kind] += 1
        log(f"{kind}: {r['name']} ({r['image']}): {len(now - r['found'])} new, {len(r['found'] - now)} gone")
        for sign, items in (("+", now - r["found"]), ("-", r["found"] - now)):
            for v in sorted(items)[:3]:
                log(f"    {sign} {' '.join(v)}")
    log(f"rechecked {len(cache)} lists in {time.monotonic() - t:.0f} s: "
        + ", ".join(f"{n} {k}" for k, n in tally.items()))

    for f in (DATA / "lists").iterdir():
        if time.time() - f.stat().st_mtime > KEEP_DAYS * 86400:
            f.unlink()
    have = list((DATA / "lists").glob("*.gz"))
    log(f"lists: {len(have)}, {sum(f.stat().st_size for f in have) / 1e6:.1f} MB; "
        f"{built} made, {failed} failed, {len(missing) - built - failed} left for the next run")
    if cache and errors == len(cache):
        sys.exit("every recheck failed")


CONFIG_YAML = TMP / "trivy.yaml"
if __name__ == "__main__":
    main()
