#!/usr/bin/env python3
"""Canary test for infrastructure images: is the new image on these nodes as good
as the old one, and safe to put on the rest?

  canary.py check <component> <node>...   test nodes that already run the new image
  canary.py swap  <component> <node> <image> --yes
                                          put the image on ONE node (a DaemonSet on
                                          OnDelete), run the quick tests, and put the
                                          old image back if they fail
  canary.py storage [--node A --to B]     full Longhorn test on a throwaway volume
  canary.py list                          components

`check` runs the quick tests, then looks at everything since the pod started:
restarts, log errors, memory, CPU, disks, alerts, etcd, and at least one hourly
Longhorn backup. It waits only if the pods are younger than --minutes (40) or no
backup has run since. Nodes still on the old image are the comparison; if there are none, the old
pods' own logs (Loki) and metrics from the days before.

Exit code: 0 PASS, 1 FAIL, 2 wrong usage. Anything that can't be measured is a
FAIL, never a silent pass. WARN lines need a look but don't stop a rollout.
Temporary pods, one network rule and one test volume are made in argo-builds and
deleted again. How to use it: docs/runbooks/canary-test.md.
"""
import argparse
import contextlib
import json
import re
import signal
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

NETTOOLS = "ghcr.io/ionblaster77/patched/nettools@sha256:0ef0af0cd6c09113a0f32e47652c07258006c5425c2297ede1791c1c9eef1f2f"
NS = "argo-builds"
LH = "longhorn-system"
LABEL = "homelab/canary-test"
TZ = ZoneInfo("Australia/Adelaide")
PROM = "/api/v1/namespaces/monitoring/services/monitoring-kube-prometheus-prometheus:9090/proxy/api/v1/query?query="

# known: log errors that are normal for that program, with the reason
COMPONENTS = {
    "cilium-envoy": dict(ns="kube-system", selector="k8s-app=cilium-envoy", container="cilium-envoy",
                         ds="cilium-envoy", tests=("net",), known={}),
    "cilium": dict(ns="kube-system", selector="k8s-app=cilium", container="cilium-agent",
                   ds="cilium", tests=("net",), known={}),
    "longhorn-manager": dict(ns=LH, selector="app=longhorn-manager", container="longhorn-manager",
                             ds=None, tests=("storage",), known={
                                 r"waiting for attachment backup-controller-\S+ to be attached": "every backup waits for its volume, then completes",
                                 r"the object has been modified": "two writers at once; retried",
                             }),
    "longhorn-csi-plugin": dict(ns=LH, selector="app=longhorn-csi-plugin", container="longhorn-csi-plugin",
                                ds=None, tests=("storage",), known={}),
}
BAD_LOG = re.compile(r"\[(error|critical)\]|level=(error|fatal|panic)|^(E|F)\d{4} |\bpanic:|segmentation fault", re.I)
WARN_LOG = re.compile(r"\[warning\]|level=warn|^W\d{4} ", re.I)


# ---- results ----
class Report:
    def __init__(self):
        self.failed, self.warned = [], []

    def line(self, state, text):
        print(f"{state:<5} {text}", flush=True)

    def ok(self, text):
        self.line("ok", text)

    def warn(self, text):
        self.warned.append(text)
        self.line("WARN", text)

    def fail(self, text):
        self.failed.append(text)
        self.line("FAIL", text)

    def expect(self, good, text, detail=""):
        self.ok(text) if good else self.fail(text + (f": {detail}" if detail else ""))
        return bool(good)

    def verdict(self, what):
        state = "FAIL" if self.failed else "PASS"
        print(f"\n{state}: {what} ({len(self.failed)} failed, {len(self.warned)} to look at), {clock()}")
        for t in self.failed:
            print(f"  failed: {t}")
        return 1 if self.failed else 0


def clock(t=None):
    return datetime.fromtimestamp(t or time.time(), TZ).strftime("%-d %b %-I:%M:%S%p").replace("AM", "am").replace("PM", "pm")


# ---- kubectl ----
def kubectl(*args, data=None, timeout=60, check=True):
    p = subprocess.run(["kubectl", *args], input=data, capture_output=True, text=True, timeout=timeout)
    if check and p.returncode:
        raise RuntimeError(f"kubectl {' '.join(args)[:90]}: {p.stderr.strip()[:300]}")
    return p.stdout


def get(*args):
    return json.loads(kubectl("get", *args, "-o", "json"))


def apply(*objs):
    kubectl("apply", "-f", "-", data=json.dumps({"apiVersion": "v1", "kind": "List", "items": list(objs)}))


def sh(pod, script, timeout=60, ns=NS):
    return kubectl("exec", "-n", ns, pod, "--", "sh", "-c", script, timeout=timeout)


def wait_for(fn, seconds, every=2):
    end = time.time() + seconds
    while True:
        v = fn()
        if v or time.time() > end:
            return v
        time.sleep(every)


def epoch(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).astimezone(timezone.utc).timestamp()


def prom(query):
    """[(labels, value)]; an empty answer stays empty, so callers must decide."""
    r = json.loads(kubectl("get", "--raw", PROM + urllib.parse.quote(query, safe="")))
    return [(x["metric"], float(x["value"][1])) for x in r["data"]["result"]]


def prom1(query):
    r = prom(query)
    return r[0][1] if r else None


# ---- pure rules (tests: test_canary.py) ----
def normalise(line):
    """A log line without what differs every time: times, numbers, ids, names."""
    line = re.sub(r"^\[[^\]]*\]|^time=\S+|\btime=\"[^\"]*\"", "", line)
    line = re.sub(r"\b[0-9a-f]{8}-[0-9a-f-]{27}\b|\b(0x)?[0-9a-f]{10,}\b", "#", line)
    line = re.sub(r"\b[0-9a-f]*\d[0-9a-f]*\b|\b[0-9a-f]{4,}\b", "#", line)
    line = re.sub(r"\d+", "#", line)
    return line.strip()[:200]


def new_log_patterns(lines, ref_lines, known, pattern):
    """Patterns in `lines` that match `pattern`, aren't in the old image's log and aren't known."""
    seen = {normalise(x) for x in ref_lines if pattern.search(x)}
    out = {}
    for x in lines:
        if pattern.search(x) and not any(re.search(k, x) for k in known):
            n = normalise(x)
            if n not in seen:
                out[n] = out.get(n, 0) + 1
    return out


def fragments(pattern):
    """The two longest pieces of a normalised line that are the same every time, without
    half words next to an id (snapshot-1a2b and hourly-b-3c4d are both just a name)."""
    parts = re.split(r"[#`]", re.sub(r"[^\s\"=(]*#[^\s\"]*", "#", pattern))
    return sorted((x for x in parts if len(x.strip()) >= 12), key=len, reverse=True)[:2]


def judge_restarts(count, ready, last_end, created):
    """One restart while starting is worth a look; any later one is a failure."""
    text = f"{count} restart" + ("" if count == 1 else "s") + ("" if ready else ", NOT READY")
    if not ready or count > 1 or (count and (not last_end or last_end - created > 180)):
        return "FAIL", text
    return ("WARN", text + ", while it was starting") if count else ("ok", text)


def judge_memory(peak, limit, ref_peak):
    mb = peak / 1e6
    if limit and peak > 0.8 * limit:
        return "FAIL", f"memory peak {mb:.0f} MB is over 80% of its {limit / 1e6:.0f} MB limit"
    if ref_peak and peak > 2 * ref_peak + 64e6:
        return "FAIL", f"memory peak {mb:.0f} MB, old image at most {ref_peak / 1e6:.0f} MB"
    return "ok", f"memory peak {mb:.0f} MB" + (f", old image {ref_peak / 1e6:.0f} MB" if ref_peak else "") + \
        (f", limit {limit / 1e6:.0f} MB" if limit else "")


def judge_cpu(avg, ref_avg):
    if ref_avg is not None and avg > 3 * ref_avg + 0.05:
        return "FAIL", f"CPU average {avg * 1000:.0f}m, old image {ref_avg * 1000:.0f}m"
    return "ok", f"CPU average {avg * 1000:.0f}m" + (f", old image {ref_avg * 1000:.0f}m" if ref_avg is not None else "")


def differing_sites(new, ref):
    return [f"{h} {ref.get(h, 'missing')} -> {new.get(h, 'missing')}" for h in sorted(set(new) | set(ref)) if new.get(h) != ref.get(h)]


def quiet_time(minute):
    """Outside the hourly Longhorn backup (:30, about 8 min) and the etcd backup (:47)."""
    return not (22 <= minute <= 40 or 45 <= minute <= 49)


# ---- cluster gate ----
def gate(r, since=None):
    """Healthy and quiet? `since`: also no etcd election after that time."""
    def nodes():
        bad = [n["metadata"]["name"] for n in get("nodes")["items"]
               if not any(c["type"] == "Ready" and c["status"] == "True" for c in n["status"]["conditions"])]
        return not bad, "all nodes ready", ", ".join(bad)

    def volumes():
        v = [x for x in get("volumes.longhorn.io", "-n", LH)["items"] if x["status"].get("state") == "attached"]
        bad = [x["metadata"]["name"] for x in v if x["status"].get("robustness") != "healthy"]
        return v and not bad, f"{len(v)} volumes in use, all healthy", ", ".join(bad) or "no volumes found"

    def backups():
        b = [x for x in get("backups.longhorn.io", "-n", LH)["items"] if x["status"].get("state") in ("InProgress", "Pending")]
        return not b, "no Longhorn backup running", str(len(b))

    def databases():
        c = [x for x in get("clusters.postgresql.cnpg.io", "-A")["items"]
             if x["metadata"].get("annotations", {}).get("cnpg.io/hibernation") != "on"]
        bad = [x["metadata"]["name"] for x in c if x.get("status", {}).get("readyInstances") != x["spec"]["instances"]]
        return c and not bad, f"{len(c)} databases complete", ", ".join(bad) or "no databases found"

    def etcd():
        up = prom1("count(etcd_server_has_leader==1)")
        if since:
            n = prom1(f"max(increase(etcd_server_leader_changes_seen_total[{max(2, int((time.time() - since) / 60))}m]))")
            return up == 3 and n is not None and n < 0.5, "etcd: 3 members, no election", f"members {up}, elections {n}"
        return up == 3, "etcd: 3 members", f"members {up}"

    good = True
    with ThreadPoolExecutor() as ex:
        for f in [ex.submit(x) for x in (nodes, volumes, backups, databases, etcd)]:
            try:
                good &= r.expect(*f.result())
            except Exception as e:
                r.fail(f"cluster check: {e}")
                good = False
    return good


# ---- temporary pods ----
def pod(name, node, host=False, pvc=None, server=False):
    vol = {"name": "d", "persistentVolumeClaim": {"claimName": pvc}} if pvc else {"name": "d", "emptyDir": {"sizeLimit": "8Mi"}}
    cmd = "sleep 3600"
    if server:
        # nettools has no web server: nc answers one request at a time, so the clients retry
        cmd = ("for p in 8080 8081; do while :; do printf 'HTTP/1.1 200 OK\\r\\nContent-Length: 3\\r\\nConnection: close\\r\\n\\r\\nyes'"
               " | timeout 20 nc -l -N -p $p > /dev/null 2>&1 || sleep 0.1; done & done; wait")
    return {"apiVersion": "v1", "kind": "Pod",
            "metadata": {"name": name, "namespace": NS, "labels": {LABEL: "host" if host else "volume" if pvc else "pod", "homelab/canary-pod": name}},
            "spec": {"nodeName": node, "hostNetwork": host, "restartPolicy": "Never", "activeDeadlineSeconds": 3600,
                     "terminationGracePeriodSeconds": 0, "automountServiceAccountToken": False, "tolerations": [{"operator": "Exists"}],
                     "securityContext": {"runAsNonRoot": True, "runAsUser": 1000, "runAsGroup": 1000, "fsGroup": 1000, "seccompProfile": {"type": "RuntimeDefault"}},
                     "containers": [{"name": "t", "image": NETTOOLS, "command": ["sh", "-c", cmd], "volumeMounts": [{"name": "d", "mountPath": "/d"}],
                                     "securityContext": {"allowPrivilegeEscalation": False, "readOnlyRootFilesystem": True, "capabilities": {"drop": ["ALL"]}},
                                     "resources": {"requests": {"cpu": "1m", "memory": "8Mi"}, "limits": {"memory": "96Mi"}}}],
                     "volumes": [vol]}}


def ready(*names, seconds=90):
    kubectl("wait", "-n", NS, "--for=condition=Ready", *[f"pod/{n}" for n in names], f"--timeout={seconds}s", timeout=seconds + 10)


# ---- network ----
RULE = {"apiVersion": "cilium.io/v2", "kind": "CiliumNetworkPolicy",
        "metadata": {"name": "canary-test", "namespace": NS, "labels": {LABEL: "rule"}},
        "spec": {"endpointSelector": {"matchLabels": {LABEL: "pod"}},
                 "egress": [{"toEndpoints": [{"matchLabels": {LABEL: "pod"}}]}],
                 # 8081 listens too but isn't allowed; /blocked is refused by the proxy on the server's node
                 "ingress": [{"fromEndpoints": [{"matchLabels": {LABEL: "pod"}}],
                              "toPorts": [{"ports": [{"port": "8080", "protocol": "TCP"}], "rules": {"http": [{"method": "GET", "path": "/allowed"}]}}]}]}}


class Net:
    """One host-network and one ordinary pod on each node, and a rule between them."""

    def __init__(self, nodes):
        self.nodes = nodes
        routes = get("httproutes.gateway.networking.k8s.io", "-A")["items"]
        self.hosts = sorted({h for x in routes for h in x["spec"].get("hostnames", []) if "*" not in h})
        gw = [a["value"] for x in get("gateways.gateway.networking.k8s.io", "-A")["items"] for a in x["status"].get("addresses", [])]
        self.gateway = ARGS.gateway or gw[0]

    def __enter__(self):
        left = get("pod", "-n", NS, "-l", f"{LABEL} in (host,pod)")["items"]
        if left:
            raise RuntimeError("test pods are already there: another run, or one that was cut off. If nobody is testing: "
                               f"kubectl delete pod,ciliumnetworkpolicy -n {NS} -l '{LABEL} in (host,pod,rule)'")
        try:
            apply(RULE, *[pod(f"canary-host-{n}", n, host=True) for n in self.nodes], *[pod(f"canary-pod-{n}", n, server=True) for n in self.nodes])
            ready(*[f"canary-{k}-{n}" for n in self.nodes for k in ("host", "pod")])
            self.ip = {n: get("pod", "-n", NS, f"canary-pod-{n}")["status"]["podIP"] for n in self.nodes}
        except Exception:
            self.clean()
            raise
        return self

    def clean(self):
        kubectl("delete", "pod,ciliumnetworkpolicy", "-n", NS, "-l", f"{LABEL} in (host,pod,rule)", "--ignore-not-found", "--timeout=60s", timeout=70)

    def __exit__(self, *_):
        self.clean()

    def sites(self, node):
        script = "echo '" + "\n".join(self.hosts) + "' | xargs -P 16 -I{} sh -c 'echo {} $(curl -sk -o /dev/null -m 10 -w %{http_code} --resolve {}:443:" + self.gateway + " https://{}/)'"
        return dict(x.split() for x in sh(f"canary-host-{node}", script, 90).splitlines())

    def paths(self, node, peer):
        """What a pod on `node` can and can't reach. Server tests run on `node`, so its proxy decides."""
        me, other = f"canary-pod-{node}", f"canary-pod-{peer}"
        code = "curl -s -o /dev/null -m {t} --retry 4 --retry-delay 1 --retry-connrefused -w %{{http_code}} {u} || true"
        jobs = {
            "cluster DNS": (me, "dig +short +time=2 +tries=2 kubernetes.default.svc.cluster.local | head -1", r"^\d+\."),
            "internet DNS": (me, "dig +short +time=3 +tries=2 github.com | head -1", r"^\d+\."),
            "Kubernetes API": (me, code.format(t=5, u="-k https://kubernetes.default.svc/healthz"), r"^(200|401)$"),  # 401: it answered, no login here
            "internet": (me, code.format(t=10, u="https://github.com/"), r"^200$"),
            f"traffic to {peer}": (me, code.format(t=5, u=f"http://{self.ip[peer]}:8080/allowed"), r"^200$"),
            f"traffic from {peer}": (other, code.format(t=5, u=f"http://{self.ip[node]}:8080/allowed"), r"^200$"),
            "blocked page stays blocked": (other, code.format(t=5, u=f"http://{self.ip[node]}:8080/blocked"), r"^403$"),
            "blocked port stays blocked": (other, code.format(t=4, u=f"http://{self.ip[node]}:8081/allowed"), r"^000$"),
        }
        with ThreadPoolExecutor() as ex:
            got = {k: ex.submit(sh, p, c, 30) for k, (p, c, _) in jobs.items()}
            return {k: (bool(re.search(jobs[k][2], v.result().strip())), v.result().strip() or "no answer") for k, v in got.items()}


def cilium_state(node):
    a = get("pod", "-n", "kube-system", "-l", "k8s-app=cilium", "--field-selector", f"spec.nodeName={node}")["items"][0]["metadata"]["name"]

    def x(*c):
        return kubectl("exec", "-n", "kube-system", a, "-c", "cilium-agent", "--", *c, timeout=40, check=False)
    st = x("cilium-dbg", "status", "--brief").strip()
    m = re.search(r"(\d+)/(\d+) reachable", x("cilium-health", "status", "--succinct"))
    bgp = len(re.findall(r"\bestablished\b", x("cilium-dbg", "shell", "bgp/peers")))
    good = st == "OK" and m and m[1] == m[2] and bgp >= 1
    return good, f"Cilium agent {st or 'no answer'}, nodes reachable {m[0].split()[0] if m else 'unknown'}, router sessions {bgp}"


def net_tests(r, nodes, refs, baseline=None):
    """Quick network tests. baseline: {host: code} from before a swap, else a node on the old image."""
    ref = refs[0] if refs else None
    use = list(dict.fromkeys(nodes + ([ref] if ref else [])))
    if len(use) < 2:
        others = [n["metadata"]["name"] for n in get("nodes")["items"] if n["metadata"]["name"] not in use]
        use.append(others[-1])
    with Net(use) as net:
        with ThreadPoolExecutor() as ex:
            sites = {n: ex.submit(net.sites, n) for n in use}
            paths = {n: ex.submit(net.paths, n, ref if ref and ref != n else next(x for x in use if x != n)) for n in nodes}
            state = {n: ex.submit(cilium_state, n) for n in nodes}
            sites = {n: f.result() for n, f in sites.items()}
        for n in nodes:
            base = baseline or (sites[ref] if ref else None)
            new = sites[n]
            dead = [h for h, c in new.items() if c == "000"]
            diff = differing_sites(new, base) if base else []
            # One slow site isn't a fault: ask again before judging
            if dead or diff:
                time.sleep(5)
                new = net.sites(n)
                dead, diff = [h for h, c in new.items() if c == "000"], differing_sites(new, base) if base else []
            r.expect(len(new) == len(net.hosts) > 0 and not dead and not diff,
                     f"{n}: {len(net.hosts)} websites answer" + (f" the same as {'before' if baseline else 'through ' + ref}" if base else ""),
                     "; ".join((diff or dead)[:6]) or f"{len(new)} of {len(net.hosts)} tested")
            for k, (good, got) in paths[n].result().items():
                r.expect(good, f"{n}: {k}", f"got {got}")
            r.expect(state[n].result()[0], f"{n}: {state[n].result()[1]}")


# ---- storage ----
def storage_test(r, a, b):
    """Everything a volume goes through, on a throwaway volume of 500 MiB, from node a to node b."""
    vc = "canary-vol"
    snapc = {"apiVersion": "snapshot.storage.k8s.io/v1", "kind": "VolumeSnapshotClass", "metadata": {"name": "canary-test-snap", "labels": {LABEL: "volume"}},
             "driver": "driver.longhorn.io", "deletionPolicy": "Delete", "parameters": {"type": "snap"}}

    def claim(name, size, source=None):
        s = {"accessModes": ["ReadWriteOnce"], "storageClassName": "longhorn-nvme-double", "resources": {"requests": {"storage": size}}}
        if source:
            s["dataSource"] = {"name": source, "kind": "VolumeSnapshot", "apiGroup": "snapshot.storage.k8s.io"}
        return {"apiVersion": "v1", "kind": "PersistentVolumeClaim", "metadata": {"name": name, "namespace": NS, "labels": {LABEL: "volume"}}, "spec": s}

    def snap(name, cls):
        return {"apiVersion": "snapshot.storage.k8s.io/v1", "kind": "VolumeSnapshot", "metadata": {"name": name, "namespace": NS, "labels": {LABEL: "volume"}},
                "spec": {"volumeSnapshotClassName": cls, "source": {"persistentVolumeClaimName": vc}}}

    def bound(name):
        kubectl("wait", "-n", NS, "--for=jsonpath={.status.phase}=Bound", f"pvc/{name}", "--timeout=90s", timeout=100)
        return get("pvc", "-n", NS, name)["spec"]["volumeName"]

    def same(p):
        return "OK" in sh(p, "sha256sum -c /d/sum")

    def volume(v):
        return get("volumes.longhorn.io", "-n", LH, v)

    vols = []

    def step(name, fn):
        t = time.time()
        try:
            good, detail = fn(), ""
        except Exception as e:
            good, detail = False, str(e)[:250]
        if not r.expect(good, f"storage: {name} ({time.time() - t:.0f} s)", detail):
            raise StopIteration

    def create():
        apply(claim(vc, "500Mi"))
        vols.append(bound(vc))
        apply(pod("canary-vol-a", a, pvc=vc))
        ready("canary-vol-a")
        sh("canary-vol-a", "head -c 50000000 /dev/urandom > /d/f; sha256sum /d/f > /d/sum; sync")
        return same("canary-vol-a")

    def resize():
        kubectl("patch", "pvc", "-n", NS, vc, "-p", '{"spec":{"resources":{"requests":{"storage":"1000Mi"}}}}')
        big = wait_for(lambda: int(sh("canary-vol-a", "df -Pm /d | tail -1").split()[1]) > 700, 120, 3)
        return big and same("canary-vol-a")

    def rebuild():
        v = vols[0]

        def copies():
            return [x for x in get("replicas.longhorn.io", "-n", LH)["items"]
                    if x["spec"]["volumeName"] == v and x["status"].get("currentState") == "running"]
        want = volume(v)["spec"]["numberOfReplicas"]
        # Longhorn first adds a copy on the app's node and then drops one elsewhere (data locality).
        # If that node has no room, the extra copy is never started and isn't counted.
        if not wait_for(lambda: volume(v)["status"]["robustness"] == "healthy" and len(copies()) == want, 180, 3):
            raise RuntimeError(f"not settled: {len(copies())} copies, wanted {want}")
        mine = copies()
        gone = mine[0]["metadata"]["name"]
        kubectl("delete", "replicas.longhorn.io", "-n", LH, gone, "--timeout=60s", timeout=70)

        def done():
            now = copies()
            return len(now) >= want and gone not in [x["metadata"]["name"] for x in now] and volume(v)["status"]["robustness"] == "healthy"
        return wait_for(done, 180, 3) and same("canary-vol-a")

    def restore(name, cls):
        def run():
            apply(snap(name, cls))
            kubectl("wait", "-n", NS, "--for=jsonpath={.status.readyToUse}=true", f"volumesnapshot/{name}", "--timeout=120s", timeout=130)
            apply(claim(f"{name}-copy", "1000Mi", name))
            vols.append(bound(f"{name}-copy"))
            apply(pod(f"{name}-pod", b, pvc=f"{name}-copy"))
            ready(f"{name}-pod", seconds=150)
            return same(f"{name}-pod")
        return run

    def move():
        sh("canary-vol-a", "sync")
        kubectl("delete", "pod", "-n", NS, "canary-vol-a", "--timeout=60s", timeout=70)
        apply(pod("canary-vol-b", b, pvc=vc))
        ready("canary-vol-b", seconds=150)
        return same("canary-vol-b")

    def clean():
        def rm(kind, *names):
            kubectl("delete", kind, "-n", NS, *names, "--ignore-not-found", "--timeout=90s", timeout=100)
        rm("pod", "-l", f"{LABEL}=volume")
        rm("pvc", "canary-snap-copy", "canary-backup-copy")
        rm("volumesnapshot", "-l", f"{LABEL}=volume")
        rm("pvc", "-l", f"{LABEL}=volume")
        kubectl("delete", "volumesnapshotclass", "canary-test-snap", "--ignore-not-found")

        def left():
            live = {x["metadata"]["name"] for x in get("volumes.longhorn.io", "-n", LH)["items"]}
            return live & set(vols)
        wait_for(lambda: not left(), 90, 3)
        # The backup on the NAS went with its snapshot; drop the empty entry of this test volume too
        for x in get("backupvolumes.longhorn.io", "-n", LH)["items"]:
            if x["spec"].get("volumeName") in vols:
                kubectl("delete", "backupvolumes.longhorn.io", "-n", LH, x["metadata"]["name"], "--timeout=90s", timeout=100)
        return not left()

    if get("pvc", "-n", NS, "-l", f"{LABEL}=volume")["items"]:
        r.fail("storage: a test volume is still there from another run; look at it first")
        return
    try:
        apply(snapc)
        step(f"create, attach on {a}, write", create)
        step("grow while in use", resize)
        step("lose a copy, rebuild it", rebuild)
        step(f"snapshot, restore on {b}", restore("canary-snap", "canary-test-snap"))
        step(f"back up to the NAS, restore on {b}", restore("canary-backup", "longhorn-backup-vsc"))
        step(f"move from {a} to {b}", move)
    except StopIteration:
        pass
    finally:
        t = time.time()
        try:
            r.expect(clean(), f"storage: delete everything again ({time.time() - t:.0f} s)")
        except Exception as e:
            r.fail(f"storage: test volume not fully deleted: {e}")


# ---- what happened since the pods started ----
def pods_by_node(c):
    out = {}
    for p in get("pod", "-n", c["ns"], "-l", c["selector"])["items"]:
        if p["metadata"].get("deletionTimestamp"):
            continue
        s = next((x for x in p["status"].get("containerStatuses", []) if x["name"] == c["container"]), None)
        if s:
            out[p["spec"]["nodeName"]] = dict(pod=p["metadata"]["name"], digest=s["imageID"].split("@")[-1], image=next(x["image"] for x in p["spec"]["containers"] if x["name"] == c["container"]).split("@")[0], restarts=s["restartCount"],
                                              ready=s["ready"], start=epoch(s["state"]["running"]["startedAt"]) if "running" in s["state"] else time.time(),
                                              created=epoch(p["metadata"]["creationTimestamp"]),
                                              ended=epoch(t["finishedAt"]) if (t := s.get("lastState", {}).get("terminated")) else None)
    return out


class Loki:
    """Did this component log such a line before `end`? Loki isn't reachable through the
    API server, so this uses a port-forward."""

    def __init__(self, c, end, days=10):
        self.c, self.end, self.start, self.cache = c, end, end - days * 86400, {}

    def __enter__(self):
        self.fwd = subprocess.Popen(["kubectl", "port-forward", "-n", "logging", "svc/loki", ":3100"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        self.port = re.search(r":(\d+) ->", self.fwd.stdout.readline())[1]
        return self

    def __exit__(self, *_):
        self.fwd.terminate()

    def seen(self, pattern):
        if pattern not in self.cache:
            self.cache[pattern] = self.ask(pattern)
        return self.cache[pattern]

    def ask(self, pattern):
        parts = fragments(pattern)
        if not parts:
            return False
        q = {"query": f'{{namespace="{self.c["ns"]}",container="{self.c["container"]}"}}' + "".join(f" |= `{x}`" for x in parts),
             "limit": 1, "start": int(self.start * 1e9), "end": int(self.end * 1e9)}
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/loki/api/v1/query_range?{urllib.parse.urlencode(q)}", timeout=90) as x:
            return bool(json.load(x)["data"]["result"])


def finished_backup(after):
    """The newest hourly or daily Longhorn backup run that began after `after` and ended."""
    jobs = [j for j in get("jobs", "-n", LH)["items"] if re.match(r"(hourly|daily|weekly)-backup-", j["metadata"]["name"])]
    done = [j for j in jobs if epoch(j["metadata"]["creationTimestamp"]) > after and j["status"].get("completionTime")]
    return max(done, key=lambda j: j["status"]["completionTime"], default=None)


def history(r, c, nodes, refs, pods):
    def one(n):
        p = pods[n]
        mins = max(5, min(1440, int((time.time() - p["start"]) / 60)))
        w = f"[{mins}m]"
        sel = '{namespace="%s",container="%s",pod="%s"}'
        me = sel % (c["ns"], c["container"], p["pod"])
        state, text = judge_restarts(p["restarts"], p["ready"], p["ended"], p["created"])
        out = [(state, f"running since {clock(p['start'])}, {text}")]
        peak = prom1(f"max(max_over_time(container_memory_working_set_bytes{me}{w}))")
        cpu = prom1(f"sum(rate(container_cpu_usage_seconds_total{me}{w}))")
        limit = prom1("max(kube_pod_container_resource_limits" + me.replace("}", ',resource="memory"}') + ")")
        rp = [prom1(f"max(max_over_time(container_memory_working_set_bytes{sel % (c['ns'], c['container'], pods[x]['pod'])}{w}))") for x in refs]
        rc = [prom1(f"sum(rate(container_cpu_usage_seconds_total{sel % (c['ns'], c['container'], pods[x]['pod'])}{w}))") for x in refs]
        if not refs:
            rp, rc = [old_peak], [old_cpu]
        out.append(judge_memory(peak, limit, max([x for x in rp if x], default=None)) if peak else ("FAIL", "memory: no data"))
        out.append(judge_cpu(cpu, max([x for x in rc if x is not None], default=None)) if cpu is not None else ("FAIL", "CPU: no data"))
        io = 'sum(avg_over_time(rate(node_disk_io_time_weighted_seconds_total[5m])[%dm:5m]%s) * on(instance) group_left() node_uname_info{nodename="%s"})'
        now, day = prom1(io % (mins, "", n)), prom1(io % (mins, " offset 1d", n))
        if now is None:
            out.append(("FAIL", "disks: no data"))
        elif day is None:
            out.append(("WARN", "disks: nothing to compare with from yesterday"))
        else:
            out.append(("WARN" if now > 3 * day + 1 else "ok", f"disk queue {now:.1f} on average, same time yesterday {day:.1f}"))
        lines = kubectl("logs", "-n", c["ns"], p["pod"], "-c", c["container"], f"--since={int(time.time() - p['created']) + 60}s", timeout=90).splitlines()
        new, odd = [new_log_patterns(lines, ref_log, c["known"], x) for x in (BAD_LOG, WARN_LOG)]
        if old_logs:
            new, odd = [{k: v for k, v in x.items() if not old_logs.seen(k)} for x in (new, odd)]
        out.append(("FAIL" if new else "ok", f"log: {len(lines)} lines, {sum(new.values())} new errors" + "".join(f"\n        {v}x {k}" for k, v in list(new.items())[:8])))
        if odd:
            out.append(("WARN", "log: warnings the old image doesn't have" + "".join(f"\n        {v}x {k}" for k, v in list(odd.items())[:5])))
        crashed = []
        for x in get("pod", "-A", "--field-selector", f"spec.nodeName={n}")["items"]:
            for s in x["status"].get("containerStatuses", []):
                t = s.get("lastState", {}).get("terminated")
                if t and t.get("finishedAt") and epoch(t["finishedAt"]) > p["start"]:
                    crashed.append(f"{x['metadata']['namespace']}/{x['metadata']['name']} ({t.get('reason')})")
        out.append(("WARN", "other pods restarted here since: " + ", ".join(crashed[:6])) if crashed else ("ok", "no other pod on this node restarted"))
        return out

    ref_log, old_peak, old_cpu, before = [], None, None, None
    if not refs:
        ago = int((time.time() - min(p["created"] for p in pods.values())) / 60) + 5
        was = f'{{namespace="{c["ns"]}",container="{c["container"]}"}}'
        old_peak = prom1(f"max(max_over_time(container_memory_working_set_bytes{was}[3d] offset {ago}m))")
        old_cpu = prom1(f"max(rate(container_cpu_usage_seconds_total{was}[1d] offset {ago}m))")
        before = time.time() - ago * 60
        r.ok(f"no old image left: comparing with the old pods' logs (10 days) and metrics before {clock(before)}")
    for x in refs:
        ref_log += kubectl("logs", "-n", c["ns"], pods[x]["pod"], "-c", c["container"], "--tail=50000", timeout=90).splitlines()
    old_logs = None if refs else Loki(c, before)
    with old_logs or contextlib.nullcontext(), ThreadPoolExecutor() as ex:
        for n, f in {n: ex.submit(one, n) for n in nodes}.items():
            try:
                for state, text in f.result():
                    {"ok": r.ok, "WARN": r.warn, "FAIL": r.fail}[state](f"{n}: {text}")
            except Exception as e:
                r.fail(f"{n}: {e}")

    start = min(pods[n]["start"] for n in nodes)
    w = f"{max(5, int((time.time() - start) / 60))}m"
    faulted = prom1(f'max_over_time(count(longhorn_volume_robustness{{state="faulted"}}==1)[{w}:1m])')
    seen = prom1("count(longhorn_volume_robustness)")
    r.expect(seen and not faulted, "no volume lost all its copies since", f"{faulted} volumes" if seen else "no data")
    alerts = prom(f'max by(alertname,severity,node,namespace)(max_over_time(ALERTS{{alertstate="firing"}}[{w}])) unless max by(alertname,severity,node,namespace)(ALERTS{{alertstate="firing"}} offset {w})')
    crit = sorted({a["alertname"] for a, _ in alerts if a.get("severity") == "critical"})
    other = sorted({a["alertname"] for a, _ in alerts if a.get("severity") not in ("critical", "none")})
    r.expect(not crit, "no critical alert started since", ", ".join(crit))
    if other:
        r.warn("alerts that started since: " + ", ".join(other))
    job = finished_backup(max(pods[n]["start"] for n in nodes))
    if not job:
        r.fail("no Longhorn backup has run since the last swap")
    else:
        b0 = epoch(job["metadata"]["creationTimestamp"])
        b = [x for x in get("backups.longhorn.io", "-n", LH)["items"] if epoch(x["metadata"]["creationTimestamp"]) >= b0]
        bad = [x for x in b if x["status"].get("state") != "Completed"]
        r.expect(b and not bad, f"Longhorn backup at {clock(b0)}: {len(b)} volumes, all complete", f"{len(bad)} of {len(b)} not complete")


# ---- commands ----
def split_nodes(c, nodes):
    pods = pods_by_node(c)
    missing = [n for n in nodes if n not in pods]
    if missing:
        sys.exit(f"no {c['container']} on: {', '.join(missing)}")
    new = {pods[n]["digest"] for n in nodes}
    if len(new) > 1:
        sys.exit("these nodes run different images: " + ", ".join(f"{n} {pods[n]['digest'][:19]}" for n in nodes))
    return pods, [n for n in sorted(pods) if pods[n]["digest"] not in new]


def cmd_check(a):
    c, r = COMPONENTS[a.component], Report()
    pods, refs = split_nodes(c, a.nodes)
    print(f"{a.component} on {', '.join(a.nodes)}: {pods[a.nodes[0]]['image']} {pods[a.nodes[0]]['digest'][:19]}\n"
          f"compared with {', '.join(refs) or 'the old pods, from their logs and metrics'}, started {clock()}\n")
    if "net" in c["tests"]:
        try:
            net_tests(r, a.nodes, refs)
        except Exception as e:
            r.fail(f"network tests: {e}")
    if r.failed and not a.keep_going:
        return r.verdict(f"{a.component} quick tests")
    youngest = max(pods[n]["start"] for n in a.nodes)

    def enough():
        return time.time() - youngest >= a.minutes * 60 and finished_backup(youngest)
    if not a.quick and not enough():
        print(f"waiting: needs {a.minutes} min and one hourly backup since {clock(youngest)}", flush=True)
        while not enough():
            if time.time() - youngest > a.minutes * 60 + 2 * 3600:
                break
            time.sleep(30)
        pods, refs = split_nodes(c, a.nodes)
    if "storage" in c["tests"] and not a.quick:
        wait_quiet()
        storage_test(r, *(a.nodes + [n for n in reversed(sorted(pods)) if n not in a.nodes])[:2])
    if not a.quick:
        try:
            history(r, c, a.nodes, refs, pods)
        except Exception as e:
            r.fail(f"history: {e}")
        gate(r, min(pods[n]["start"] for n in a.nodes))
    return r.verdict(f"{a.component} on {', '.join(a.nodes)}" + (" (quick tests only)" if a.quick else ""))


def wait_quiet():
    if not quiet_time(datetime.now().minute):
        print("waiting for the hourly backup window to pass", flush=True)
        while not quiet_time(datetime.now().minute):
            time.sleep(15)


def cmd_storage(a):
    r = Report()
    wait_quiet()
    if gate(r):
        storage_test(r, a.node, a.to)
    return r.verdict(f"storage test, {a.node} to {a.to}")


def cmd_swap(a):
    c, r = COMPONENTS[a.component], Report()
    if not c["ds"]:
        sys.exit(f"{a.component} can't be changed on one node; see the runbook")
    if not re.fullmatch(r"\S+@sha256:[0-9a-f]{64}", a.image):
        sys.exit("the image must be pinned: name:tag@sha256:...")
    ns, ds = c["ns"], c["ds"]
    d = get("ds", "-n", ns, ds)
    if d["spec"]["updateStrategy"]["type"] != "OnDelete":
        sys.exit(f"{ds} isn't on OnDelete: changing it would restart every node. Set that first (runbook)")
    old = {x["name"]: x["image"] for k in ("containers", "initContainers") for x in d["spec"]["template"]["spec"].get(k, []) if x["image"] != a.image}
    main = old.get(c["container"])
    if not main:
        sys.exit("the DaemonSet already has this image")
    # Init containers with the same image (the Cilium agent's) change with it
    change = [n for n, i in old.items() if i == main]
    if a.node not in (before := pods_by_node(c)):
        sys.exit(f"no {a.component} on {a.node}")
    if before[a.node]["digest"] == a.image.split("@")[1]:
        sys.exit(f"{a.node} already runs this image: canary.py check {a.component} {a.node}")
    if a.yes:
        wait_quiet()
    if not gate(r):
        return r.verdict("cluster not ready for a swap, nothing changed")
    if not a.yes:
        print(f"\nwould restart {before[a.node]['pod']} on {a.node} with {a.image}\nand put {main} back if the quick tests fail. Add --yes to do it.")
        return 0

    def set_image(img):
        kubectl("set", "image", "-n", ns, f"ds/{ds}", *[f"{n}={img}" for n in change])

        def noticed():  # else the next pod can still get the previous image
            d = get("ds", "-n", ns, ds)
            return d["status"].get("observedGeneration") == d["metadata"]["generation"]
        if not wait_for(noticed, 30, 1):
            raise RuntimeError(f"the cluster hasn't noticed the change to {ds}")

    def replace(seconds=120):
        """Delete this node's pod, wait for the next one. Works for a pod that never started too."""
        was = [p["metadata"]["name"] for p in get("pod", "-n", ns, "-l", c["selector"], "--field-selector", f"spec.nodeName={a.node}")["items"]]
        if was:
            kubectl("delete", "pod", "-n", ns, *was, "--timeout=90s", timeout=100)

        def up():
            p = pods_by_node(c).get(a.node)
            return p and p["pod"] not in was and p["ready"] and p
        return wait_for(up, seconds)

    hold = pod("canary-hold", a.node)
    hold["metadata"]["labels"][LABEL] = "hold"
    hold["spec"]["volumes"].append({"name": "i", "image": {"reference": a.image, "pullPolicy": "IfNotPresent"}})
    hold["spec"]["volumes"].append({"name": "o", "image": {"reference": main, "pullPolicy": "IfNotPresent"}})
    hold["spec"]["containers"][0]["volumeMounts"] += [{"name": "i", "mountPath": "/new", "readOnly": True}, {"name": "o", "mountPath": "/old", "readOnly": True}]
    start = time.time()
    try:
        apply(hold)
        ready("canary-hold", seconds=180)
        r.ok(f"both images are on {a.node}")
        with Net([a.node, next(n for n in before if n != a.node)]) as net:
            baseline = net.sites(a.node)
        try:
            set_image(a.image)
            t = time.time()
            p = replace()
        finally:
            set_image(main)  # any other restart gets the old image
        r.expect(p, f"{a.node}: new pod starts ({time.time() - t:.0f} s)", "it never became ready")
        if p:
            r.expect(p["digest"] != before[a.node]["digest"], f"{a.node}: runs {p['digest'][:19]}", "still the old image")
            time.sleep(5)
            net_tests(r, [a.node], [], baseline)
            gate(r, start)
    except Exception as e:
        r.fail(str(e))
    try:
        if r.failed and pods_by_node(c).get(a.node, {}).get("digest") != before[a.node]["digest"]:
            print(f"putting the old image back on {a.node}", flush=True)
            back = replace()
            r.expect(back and back["digest"] == before[a.node]["digest"], f"{a.node}: old image back", f"NOT back, look at {a.node} now")
    except Exception as e:
        r.fail(f"{a.node}: old image NOT back, look at it now: {e}")
    finally:
        kubectl("delete", "pod", "-n", NS, "canary-hold", "--ignore-not-found", "--wait=false")
    return r.verdict(f"swap of {a.component} on {a.node}" + ("" if r.failed else f"; now: canary.py check {a.component} {a.node}"))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(dest="cmd", required=True)
    k = s.add_parser("check")
    k.add_argument("component", choices=COMPONENTS)
    k.add_argument("nodes", nargs="+")
    k.add_argument("--minutes", type=int, default=40)
    k.add_argument("--quick", action="store_true", help="quick tests only, no history")
    k.add_argument("--keep-going", action="store_true", help="look at the history even if a quick test fails")
    k = s.add_parser("swap")
    k.add_argument("component", choices=COMPONENTS)
    k.add_argument("node")
    k.add_argument("image")
    k.add_argument("--yes", action="store_true")
    k = s.add_parser("storage")
    k.add_argument("--node", default="talos5")
    k.add_argument("--to", default="talos6")
    s.add_parser("list")
    for x in s.choices.values():
        x.add_argument("--gateway", help="test the websites through this address instead (to prove the test can fail)")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit("stopped: cleaning up"))  # so the pods are deleted
    global ARGS
    ARGS = p.parse_args()
    if ARGS.cmd == "list":
        print("\n".join(COMPONENTS))
        return 0
    return {"check": cmd_check, "swap": cmd_swap, "storage": cmd_storage}[ARGS.cmd](ARGS)


if __name__ == "__main__":
    sys.exit(main())
