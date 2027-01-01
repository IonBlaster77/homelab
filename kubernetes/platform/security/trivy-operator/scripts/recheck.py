"""Keep a package list (SBOM) per running image and recheck them all.

A list only depends on the image digest, so it is made once. Rechecking one
takes under a second and pulls nothing, which makes it cheap to ask "would a
rescan of this image find anything else?" as soon as Trivy's database changes.

Where the answer is yes and it matters, it asks the operator for that rescan,
a few per run. The operator still makes every report itself: this only marks
the old one as outdated. RESCANS_PER_RUN=0 makes it report-only.
Stdlib only. Docs: README.md, "Package lists".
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
# Rescans asked for and not done yet, at most. 0: only log the differences.
RESCANS = int(os.environ.get("RESCANS_PER_RUN", "0"))
# The operator rescans a workload when a report's copy of its pod spec hash is
# not the current one. Changing it asks for a rescan while the old report stays
# until the new one replaces it. Deleting the report would also work, but then
# Atlas sees its flaws as fixed until the scan is done.
HASH_LABEL = "resource-spec-hash"
ASKED = "rescan-requested"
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


def stopped_versions():
    """ReplicaSets kept at 0 for rollback. The operator never rescans those, so
    asking would only take up a place until the report expires."""
    out, cont = set(), ""
    while True:
        page = get(f"{API}/apis/apps/v1/replicasets?limit=200" + (f"&continue={urllib.parse.quote(cont)}" if cont else ""),
                   token=True)
        out |= {(i["metadata"]["namespace"], "ReplicaSet", i["metadata"]["name"])
                for i in page["items"] if not i["spec"].get("replicas")}
        cont = page["metadata"].get("continue")
        if not cont:
            return out


def ask_rescan(r):
    """Marks one report outdated. Refused (409) if it changed since we read it."""
    url = f"{API}/apis/aquasecurity.github.io/v1alpha1/namespaces/{r['ns']}/vulnerabilityreports/{r['report']}"
    body = {"metadata": {"resourceVersion": r["version"], "labels": {HASH_LABEL: ASKED}}}
    req, ctx = urllib.request.Request(url, json.dumps(body).encode(), method="PATCH"), None
    req.add_header("Content-Type", "application/merge-patch+json")
    if (SA / "token").exists():
        req.add_header("Authorization", "Bearer " + (SA / "token").read_text())
        ctx = ssl.create_default_context(cafile=str(SA / "ca.crt"))
    urllib.request.urlopen(req, timeout=30, context=ctx).close()


def urgency(changes):
    """0: a High/Critical with a fix. 1: a High/Critical, or any with a fix.
    None: only Medium and lower without a fix, which can wait for the daily
    rescan (those often hit every image on the same base at once)."""
    best = None
    for (_, _, _, fixed), severity in changes:
        severe = severity in ("HIGH", "CRITICAL")
        if severe and fixed:
            return 0
        if severe or fixed:
            best = 1
    return best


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
                "report": it["metadata"]["name"],
                "version": it["metadata"]["resourceVersion"],
                "asked": labels.get(HASH_LABEL) == ASKED,
                "kind": labels.get("trivy-operator.resource.kind", ""),
                "workload": labels.get("trivy-operator.resource.name", ""),
                "image": f'{r["registry"]["server"]}/{art["repository"]}',
                "digest": art["digest"],
                "at": when(r["updateTimestamp"]),
                "found": {(v["vulnerabilityID"], v["resource"], v["installedVersion"], v.get("fixedVersion") or ""):
                          v.get("severity", "") for v in r.get("vulnerabilities") or []},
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
    found = {}
    for r in json.loads(res.read_text()).get("Results") or []:
        for v in r.get("Vulnerabilities") or []:
            found[v["VulnerabilityID"], v["PkgName"], v.get("InstalledVersion", ""), v.get("FixedVersion") or ""] = \
                v.get("Severity", "")
    return found


def request_rescans(reports, wanted):
    stopped = stopped_versions()
    waiting = {(r["ns"], r["kind"], r["workload"]) for r in reports if r["asked"]} - stopped
    todo = sorted((x for o, x in wanted.items() if o not in waiting | stopped), key=lambda x: (x[0], x[1]["at"]))
    log(f"rescans worth doing: {len(todo)}, {sum(u == 0 for u, _ in todo)} for a High/Critical with a fix; "
        f"{len(waiting)} asked for earlier and not done yet")
    if not RESCANS:
        log("RESCANS_PER_RUN is 0: not asking for any")
        return
    if time.monotonic() - START > BUILD_SECONDS:
        log("too close to the storage backup: leaving them for the next run")
        return
    asked = 0
    for _, r in todo[:max(0, RESCANS - len(waiting))]:
        try:
            ask_rescan(r)
            asked += 1
            log(f"rescan asked for: {r['ns']}/{r['workload']} ({r['image']})")
        except OSError as e:  # also every HTTP error
            log(f"WARN could not ask for a rescan of {r['name']}: {e}")
    log(f"rescans asked for: {asked}, {len(todo) - asked} left")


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
    wanted = {}  # workload -> (urgency, report): one rescan covers all its containers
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
        new, gone = now.keys() - r["found"].keys(), r["found"].keys() - now.keys()
        if not new and not gone:
            tally["same"] += 1
            continue
        kind = "MISMATCH, same database" if r["at"] > downloaded else "differs, report older than database"
        tally[kind] += 1
        log(f"{kind}: {r['name']} ({r['image']}): {len(new)} new, {len(gone)} gone")
        for sign, items in (("+", new), ("-", gone)):
            for v in sorted(items)[:3]:
                log(f"    {sign} {' '.join(v)}")
        # A mismatch on the same database would come back after every rescan.
        if r["at"] > downloaded:
            continue
        u = urgency([(k, now[k]) for k in new] + [(k, r["found"][k]) for k in gone])
        owner = (r["ns"], r["kind"], r["workload"])
        if u is not None and (owner not in wanted or u < wanted[owner][0]):
            wanted[owner] = (u, r)
    log(f"rechecked {len(cache)} lists in {time.monotonic() - t:.0f} s: "
        + ", ".join(f"{n} {k}" for k, n in tally.items()))

    request_rescans(reports, wanted)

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
