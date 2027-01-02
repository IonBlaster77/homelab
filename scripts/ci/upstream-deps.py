#!/usr/bin/env python3
"""Upstream dependency check: do the pinned versions in a tree work together?

Reads the versions a commit pins and checks them against each upstream's own
compatibility data, fetched from GitHub at the pinned release tags:

  talos-k8s           Kubernetes is inside the Talos release's supported range
                      (siderolabs/talos pkg/machinery/compatibility/talosXY)
  cilium-k8s          Kubernetes is in the Cilium release's e2e-tested list
                      (cilium/cilium Documentation/network/kubernetes/
                      compatibility.rst)
  cilium-gateway-api  the Gateway API CRDs are on the minor the Cilium release
                      is built against (cilium/cilium go.mod)
  k8s-upgrade-order   Kubernetes moves one minor at a time (vs the base commit)
  talos-upgrade-path  the base Talos may be upgraded straight to the new one
                      (talosXY MinimumHostUpgradeVersion)

Pinned versions come from:
  Kubernetes   talos/controlplane.yaml kubelet image (plaintext in SOPS file)
  Talos        talos/controlplane.yaml installer image
  Cilium       kubernetes/platform/networking/cilium/chart/Chart.yaml
  Gateway API  kubernetes/platform/networking/gateway-api-crds/kustomization.yaml

Why: on 2026-12-20 these were checked by hand to see which tracking PRs could
move (Kubernetes 1.37 waits on Cilium 1.21; 1.38 on Talos 1.15; Gateway API
1.7 on Cilium). scripts/ci/upstream-hold.sh runs this for every PR and daily,
and labels held PRs upstream-hold.

Usage: upstream-deps.py [--ref COMMIT] [--base COMMIT] [--report FILE]
                        [--annotate]
  --ref     the tree to check (default HEAD; in a PR, the merge commit)
  --base    what it changes from (default: --ref's first parent, which for a
            PR merge commit is the base branch)
  --report  write a markdown report (starts with <!-- upstream-deps -->)
  --annotate  print GitHub ::error annotations for holds
Exit: 0 no holds, 1 held, 2 upstream data or a pinned version unreadable.
Set UPSTREAM_CACHE to a directory to reuse upstream files between runs.
"""

import argparse
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import urllib.error
import urllib.request

RAW = "https://raw.githubusercontent.com"
TALOS_CFG = "talos/controlplane.yaml"
CILIUM_CHART = "kubernetes/platform/networking/cilium/chart/Chart.yaml"
GATEWAY_KUST = "kubernetes/platform/networking/gateway-api-crds/kustomization.yaml"
MARK = "<!-- upstream-deps -->"


class Unavailable(Exception):
    pass


def git_show(ref, path):
    r = subprocess.run(["git", "show", f"{ref}:{path}"], capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def has_commit(ref):
    return subprocess.run(["git", "rev-parse", "--verify", "-q", f"{ref}^{{commit}}"],
                          capture_output=True).returncode == 0


def ver(s):
    """(major, minor, patch) of '1.21.0', '1.21' or '1.21.0-rc.1'."""
    m = re.match(r"(\d+)\.(\d+)(?:\.(\d+))?", s)
    return tuple(int(x or 0) for x in m.groups())


def mm(s):
    return "%d.%d" % ver(s)[:2]


def pinned(ref):
    """Versions pinned in a commit (None where unreadable)."""
    out = {"kubernetes": None, "talos": None, "cilium": None, "gateway_api": None}
    t = git_show(ref, TALOS_CFG) or ""
    m = re.search(r"^\s*image:\s*ghcr\.io/siderolabs/kubelet:v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)", t, re.M)
    out["kubernetes"] = m and m.group(1)
    m = re.search(r"^\s*image:\s*\S*installer\S*:v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)", t, re.M)
    out["talos"] = m and m.group(1)
    c = git_show(ref, CILIUM_CHART) or ""
    for item in re.split(r"^\s*-\s+", c, flags=re.M)[1:]:
        if re.search(r"(?:\A|\n)\s*name:\s*cilium\s*(?:\n|\Z)", item):
            m = re.search(r"(?:\A|\n)\s*version:\s*\"?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)", item)
            out["cilium"] = m and m.group(1)
    g = git_show(ref, GATEWAY_KUST) or ""
    m = re.search(r"^\s*-\s*v(\d+\.\d+\.\d+)/", g, re.M)
    out["gateway_api"] = m and m.group(1)
    return out


_mem = {}


def fetch(repo, tag, path):
    key = f"{repo}@{tag}:{path}"
    if key in _mem:
        return _mem[key]
    cache = os.environ.get("UPSTREAM_CACHE")
    cfile = pathlib.Path(cache) / hashlib.sha1(key.encode()).hexdigest() if cache else None
    if cfile and cfile.exists():
        _mem[key] = cfile.read_text()
        return _mem[key]
    url = f"{RAW}/{repo}/{tag}/{path}"
    err = None
    for _ in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "homelab-ci-upstream-deps"})
            with urllib.request.urlopen(req, timeout=20) as r:
                text = r.read().decode()
            break
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise Unavailable(f"{url} not found")
            err = e
        except Exception as e:  # network
            err = e
    else:
        raise Unavailable(f"{url}: {err}")
    _mem[key] = text
    if cfile:
        cfile.write_text(text)
    return text


def talos_compat(talos):
    pkg = "talos%d%d" % ver(talos)[:2]
    src = fetch("siderolabs/talos", f"v{talos}", f"pkg/machinery/compatibility/{pkg}/{pkg}.go")

    def get(name):
        m = re.search(rf'{name}\s*=\s*semver\.MustParse\("(\d+\.\d+\.\d+)"\)', src)
        if not m:
            raise Unavailable(f"{name} not found in Talos {talos} {pkg}.go")
        return m.group(1)

    return {"k8s_min": get("MinimumKubernetesVersion"),
            "k8s_max": get("MaximumKubernetesVersion"),
            "upgrade_from": get("MinimumHostUpgradeVersion")}


def cilium_k8s(cilium):
    src = fetch("cilium/cilium", f"v{cilium}", "Documentation/network/kubernetes/compatibility.rst")
    found = set()
    for line in src.splitlines():
        m = re.match(r"^\|\s*([0-9][0-9., ]*?)\s*\|", line)      # table row
        if m:
            found |= set(re.findall(r"\b1\.\d+\b", m.group(1)))
        m = re.match(r"^\*\s+(1\.\d+)\s*$", line)                 # older bullet list
        if m:
            found.add(m.group(1))
    if not found:
        raise Unavailable(f"no Kubernetes versions in Cilium {cilium} compatibility.rst")
    return sorted(found, key=ver)


def cilium_gateway(cilium):
    src = fetch("cilium/cilium", f"v{cilium}", "go.mod")
    m = re.search(r"^\s*sigs\.k8s\.io/gateway-api\s+v(\d+\.\d+\.\d+)", src, re.M)
    if not m:
        raise Unavailable(f"sigs.k8s.io/gateway-api not in Cilium {cilium} go.mod")
    return m.group(1)


def evaluate(ref, base):
    new = pinned(ref)
    missing = [k for k, v in new.items() if not v]
    if missing:
        raise Unavailable(f"could not read the pinned {', '.join(missing)} in {ref}")
    old = pinned(base) if base else {}
    k8s, talos, cil, gw = new["kubernetes"], new["talos"], new["cilium"], new["gateway_api"]
    res = []  # (rule, held, message, file)

    tc = talos_compat(talos)
    rng = f"{mm(tc['k8s_min'])}–{mm(tc['k8s_max'])}"
    if ver(tc["k8s_min"]) <= ver(k8s) <= ver(tc["k8s_max"]):
        res.append(("talos-k8s", False, f"Talos {talos} supports Kubernetes {rng}; Kubernetes {k8s} is inside it.", TALOS_CFG))
    elif ver(k8s) > ver(tc["k8s_max"]):
        res.append(("talos-k8s", True, f"Talos {talos} supports Kubernetes up to {mm(tc['k8s_max'])}, not {mm(k8s)}. Needs a Talos release that supports it, upgraded to first.", TALOS_CFG))
    else:
        res.append(("talos-k8s", True, f"Talos {talos} supports Kubernetes {rng}; {mm(k8s)} is too old for it. Upgrade Kubernetes before Talos.", TALOS_CFG))

    tested = cilium_k8s(cil)
    lst = ", ".join(tested)
    if mm(k8s) in tested:
        res.append(("cilium-k8s", False, f"Cilium {cil} is tested with Kubernetes {lst}; {mm(k8s)} is listed.", CILIUM_CHART))
    elif ver(mm(k8s)) > ver(tested[-1]):
        res.append(("cilium-k8s", True, f"Cilium {cil} is tested with Kubernetes {lst}, not {mm(k8s)}. Needs a Cilium release that lists it, upgraded to first.", CILIUM_CHART))
    else:
        res.append(("cilium-k8s", True, f"Cilium {cil} is tested with Kubernetes {lst}; {mm(k8s)} is no longer listed. Upgrade Kubernetes before Cilium.", CILIUM_CHART))

    cg = cilium_gateway(cil)
    if mm(gw) == mm(cg):
        res.append(("cilium-gateway-api", False, f"Gateway API CRDs {gw} match Cilium {cil} (built against {cg}).", GATEWAY_KUST))
    elif ver(mm(gw)) > ver(mm(cg)):
        res.append(("cilium-gateway-api", True, f"Gateway API CRDs are {gw} but Cilium {cil} is built against Gateway API {cg}. Needs a Cilium release built against {mm(gw)}.", GATEWAY_KUST))
    else:
        res.append(("cilium-gateway-api", True, f"Cilium {cil} is built against Gateway API {cg} but the CRDs are {gw}. Move the CRDs to {mm(cg)} together with this Cilium.", GATEWAY_KUST))

    ok8s = old.get("kubernetes")
    if ok8s and mm(ok8s) != mm(k8s):
        a, b = ver(mm(ok8s)), ver(mm(k8s))
        if a[0] == b[0] and b[1] - a[1] > 1:
            res.append(("k8s-upgrade-order", True, f"Kubernetes upgrades go one minor at a time: {mm(ok8s)} → {a[0]}.{a[1] + 1} first, then {mm(k8s)}.", TALOS_CFG))
        else:
            res.append(("k8s-upgrade-order", False, f"Kubernetes {mm(ok8s)} → {mm(k8s)} is one step.", TALOS_CFG))

    otal = old.get("talos")
    if otal and otal != talos:
        if ver(otal) < ver(tc["upgrade_from"]):
            res.append(("talos-upgrade-path", True, f"Talos {talos} can be upgraded to from {tc['upgrade_from']} or later; the base runs {otal}. Upgrade through an intermediate release first.", TALOS_CFG))
        else:
            res.append(("talos-upgrade-path", False, f"Talos {otal} → {talos} is allowed (from {tc['upgrade_from']} or later).", TALOS_CFG))

    return new, res


def report(new, res):
    held = [r for r in res if r[1]]
    # One hidden line for Atlas' Updates page ("--" would end the comment early).
    data = json.dumps({"v": 1, "checks": [{"rule": r[0], "hold": r[1], "text": r[2]} for r in res]}, ensure_ascii=False)
    out = [MARK, "<!-- upstream-deps-data %s -->" % data.replace("--", "-\\u002d"), "## Upstream dependencies", ""]
    if held:
        out.append("⏸️ **Held on upstream.** This PR has the `upstream-hold` label until the dependency below is met; the daily re-check removes it.")
    else:
        out.append("✅ No upstream holds.")
    out += ["", f"Pinned here: Kubernetes {new['kubernetes']}, Talos {new['talos']}, Cilium {new['cilium']}, Gateway API {new['gateway_api']}.", "",
            "| check | result | detail |", "|---|---|---|"]
    for rule, h, msg, _ in res:
        out.append(f"| {rule} | {'⏸️ hold' if h else '✅ ok'} | {msg} |")
    out += ["", "<sub>scripts/ci/upstream-deps.py, from upstream's own compatibility data at the pinned tags.</sub>"]
    return "\n".join(out) + "\n"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref", default="HEAD")
    ap.add_argument("--base")
    ap.add_argument("--report")
    ap.add_argument("--annotate", action="store_true")
    a = ap.parse_args()
    base = a.base or (f"{a.ref}^1" if has_commit(f"{a.ref}^1") else None)
    try:
        new, res = evaluate(a.ref, base)
    except Unavailable as e:
        print(f"::warning title=upstream-deps::{e}")
        return 2
    print(f"Pinned: Kubernetes {new['kubernetes']}, Talos {new['talos']}, Cilium {new['cilium']}, Gateway API {new['gateway_api']}")
    for rule, h, msg, f in res:
        print(f"{'HOLD' if h else 'ok  '} {rule}: {msg}")
        if h and a.annotate:
            print(f"::error file={f},title=upstream-hold ({rule})::{msg}")
    if a.report:
        pathlib.Path(a.report).write_text(report(new, res))
    return 1 if any(r[1] for r in res) else 0


if __name__ == "__main__":
    sys.exit(main())
