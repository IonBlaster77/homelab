"""Patch the .NET runtime and NuGet libraries of self-contained .NET apps in a
copied image filesystem (patch-dotnet).

Runs in a Python tooling stage of the patch build, on a copy of the image's
filesystem at ROOT (workflowtemplate-patch-dotnet.yaml); none of the app's own
code runs. Only Microsoft's and the library authors' published NuGet packages
are used, downloaded from api.nuget.org over HTTPS.

    python3 dnfix.py <root> <out dir> <delta dir> "<fixes>" "<allow-major names>"

fixes, whitespace-separated:
  runtime=10.0.16     every self-contained app on 10.0.x below .16 gets the
                      Microsoft.NETCore.App and Microsoft.AspNetCore.App runtime
                      packs of 10.0.16 (same major.minor only)
  Some.Package==1.2.3 a NuGet library listed in an app's deps.json
How:
  - An app is a folder with <app>.runtimeconfig.json listing includedFrameworks
    (self-contained). Its RID comes from <app>.deps.json (runtimeTarget).
  - Runtime: each file the runtime pack's data/RuntimeList.xml lists, and the
    app folder already has, is replaced. The pack's AssemblyVersion must equal
    the one deps.json records (a patch release never changes it), or nothing
    is written.
  - Library: the asset paths deps.json lists for it (lib/<tfm>/X.dll) are taken
    from the new package; same major unless allowed.
  - Every *.deps.json in the folder that names the old version is rewritten
    (library and target keys, fileVersion, sha512), and runtimeconfig.json's
    includedFrameworks versions too, so scanners and the host see the version
    that is really there.
  - Changed files go to <delta>, keeping owner and mode, to be layered onto the
    upstream image. Report lines start with "DNFIX|".
"""
import base64
import copy
import hashlib
import io
import json
import os
import re
import shutil
import sys
import urllib.request
import xml.etree.ElementTree as ET
import zipfile

ROOT, OUT, DELTA = sys.argv[1].rstrip("/"), sys.argv[2], sys.argv[3]
FIXES = sys.argv[4].split()
ALLOW_MAJOR = {n.lower() for n in (sys.argv[5] if len(sys.argv) > 5 else "").split()}
FEED = "https://api.nuget.org/v3-flatcontainer"
FRAMEWORK_PACKS = {"Microsoft.NETCore.App": "Microsoft.NETCore.App.Runtime",
                   "Microsoft.AspNetCore.App": "Microsoft.AspNetCore.App.Runtime"}
report = []


def say(*parts):
    line = "DNFIX|" + "|".join(str(p) for p in parts)
    print(line, flush=True)
    report.append(line)


def vkey(v):
    return tuple(int(x) for x in re.match(r"\d+(?:\.\d+)*", v).group(0).split("."))


_cache = {}


def nupkg(pkg_id, ver):
    key = (pkg_id.lower(), ver)
    if key not in _cache:
        url = "%s/%s/%s/%s.%s.nupkg" % (FEED, key[0], ver, key[0], ver)
        with urllib.request.urlopen(url, timeout=300) as r:
            data = r.read()
        sha512 = base64.b64encode(hashlib.sha512(data).digest()).decode()
        say("download", pkg_id, ver, "sha512-" + sha512, "%d bytes" % len(data))
        _cache[key] = (zipfile.ZipFile(io.BytesIO(data)), sha512)
    return _cache[key]


def find_apps():
    """[(folder, runtimeconfig path, deps.json path, rid, tfm)] for self-contained apps."""
    apps = []
    for root, dirs, files in os.walk(ROOT):
        if root == ROOT:
            dirs[:] = [d for d in dirs if d not in ("proc", "sys", "dev", "tmp")]
        for f in files:
            if not f.endswith(".runtimeconfig.json"):
                continue
            try:
                rc = json.load(open(os.path.join(root, f), encoding="utf-8-sig"))
            except ValueError:
                continue
            if not rc.get("runtimeOptions", {}).get("includedFrameworks"):
                continue
            deps = os.path.join(root, f[: -len(".runtimeconfig.json")] + ".deps.json")
            if not os.path.isfile(deps):
                continue
            target = json.load(open(deps, encoding="utf-8-sig"))["runtimeTarget"]["name"]
            m = re.match(r"\.NETCoreApp,Version=v([\d.]+)/(.+)$", target)
            if m:
                apps.append((root, os.path.join(root, f), deps, m.group(2), "net" + m.group(1)))
    return apps


def stage(path):
    """Mark path (inside ROOT) as changed: copy it to DELTA with owner and mode."""
    rel = os.path.relpath(path, ROOT)
    dst = os.path.join(DELTA, rel)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    # Parent folders keep their upstream owner and mode in the delta.
    d, parts = os.path.dirname(rel), []
    while d:
        parts.append(d)
        d = os.path.dirname(d)
    for p in reversed(parts):
        st = os.stat(os.path.join(ROOT, p))
        os.chown(os.path.join(DELTA, p), st.st_uid, st.st_gid)
        os.chmod(os.path.join(DELTA, p), st.st_mode & 0o7777)
    shutil.copy2(path, dst)
    st = os.stat(path)
    os.chown(dst, st.st_uid, st.st_gid)


def write_like(path, data):
    """Overwrite an existing file, keeping its owner and mode."""
    st = os.stat(path)
    with open(path, "wb") as fh:
        fh.write(data)
    os.chown(path, st.st_uid, st.st_gid)
    os.chmod(path, st.st_mode & 0o7777)


def deps_files(folder):
    return [os.path.join(folder, f) for f in sorted(os.listdir(folder)) if f.endswith(".deps.json")]


def rename_key(d, old, new):
    return {(new if k == old else k): v for k, v in d.items()}


def patch_runtime(app, want):
    folder, rcpath, deps, rid, tfm = app
    rc = json.load(open(rcpath, encoding="utf-8-sig"))
    changed_files, fw_updates = 0, {}
    for fw in rc["runtimeOptions"]["includedFrameworks"]:
        name, cur = fw["name"], fw["version"]
        if name not in FRAMEWORK_PACKS:
            say("skip", folder, name, cur, "no runtime pack known")
            continue
        if vkey(cur)[:2] != vkey(want)[:2]:
            say("skip", folder, name, cur, "different major.minor than %s" % want)
            continue
        if vkey(cur) >= vkey(want):
            say("skip", folder, name, cur, "already >= %s" % want)
            continue
        pack = "%s.%s" % (FRAMEWORK_PACKS[name], rid)
        z, sha512 = nupkg(pack, want)
        files = ET.fromstring(z.read("data/RuntimeList.xml")).findall("File")
        old_key = "runtimepack.%s/%s" % (pack, cur)
        new_key = "runtimepack.%s/%s" % (pack, want)
        main = json.load(open(deps, encoding="utf-8-sig"))
        tgt = main["targets"][main["runtimeTarget"]["name"]].get(old_key)
        if tgt is None:
            raise SystemExit("%s: %s not in %s" % (folder, old_key, deps))
        recorded = dict(tgt.get("runtime", {}))
        versions, plan = {}, []
        for f in files:
            base = os.path.basename(f.get("Path"))
            dst = os.path.join(folder, base)
            if not os.path.isfile(dst):
                continue
            if f.get("AssemblyVersion") and base in recorded and \
                    recorded[base].get("assemblyVersion") not in (None, f.get("AssemblyVersion")):
                raise SystemExit("%s: %s assemblyVersion %s -> %s: not a drop-in patch" % (
                    folder, base, recorded[base].get("assemblyVersion"), f.get("AssemblyVersion")))
            plan.append((dst, f.get("Path")))
            if f.get("FileVersion"):
                versions[base] = f.get("FileVersion")
        for dst, member in plan:
            write_like(dst, z.read(member))
            stage(dst)
        changed_files += len(plan)
        missing = [b for b in list(recorded) + list(tgt.get("native", {})) if not os.path.isfile(os.path.join(folder, b))]
        say("runtime", folder, name, cur, want, "%d files replaced" % len(plan),
            "%d listed in deps.json but absent" % len(missing))
        for dpath in deps_files(folder):
            d = json.load(open(dpath, encoding="utf-8-sig"))
            hit = False
            for tname in list(d.get("targets", {})):
                t = d["targets"][tname]
                if old_key in t:
                    entry = copy.deepcopy(t[old_key])
                    for asset, meta in entry.get("runtime", {}).items():
                        if asset in versions and "fileVersion" in meta:
                            meta["fileVersion"] = versions[asset]
                    for asset, meta in entry.get("native", {}).items():
                        if asset in versions and "fileVersion" in meta:
                            meta["fileVersion"] = versions[asset]
                    t[old_key] = entry
                    d["targets"][tname] = rename_key(t, old_key, new_key)
                    hit = True
            if old_key in d.get("libraries", {}):
                d["libraries"] = rename_key(d["libraries"], old_key, new_key)
                hit = True
            if hit:
                write_like(dpath, (json.dumps(d, indent=2) + "\n").encode())
                stage(dpath)
                say("deps.json", dpath[len(ROOT):], old_key, "->", new_key)
        fw_updates[name] = want
    if fw_updates:
        for fw in rc["runtimeOptions"]["includedFrameworks"]:
            fw["version"] = fw_updates.get(fw["name"], fw["version"])
        write_like(rcpath, (json.dumps(rc, indent=2) + "\n").encode())
        stage(rcpath)
    return changed_files


def best_lib_member(z, asset, tfm):
    """The new package's file for deps.json asset 'lib/<tfm>/X.dll'."""
    names = set(z.namelist())
    if asset in names:
        return asset
    base = os.path.basename(asset)
    cands = [n for n in names if re.match(r"lib/net[\d.]+/%s$" % re.escape(base), n)]
    ok = [n for n in cands if vkey(n.split("/")[1][3:]) <= vkey(tfm[3:])]
    return max(ok, key=lambda n: vkey(n.split("/")[1][3:])) if ok else None


def patch_library(app, pkg, want):
    folder, rcpath, deps, rid, tfm = app
    changed = 0
    for dpath in deps_files(folder):
        d = json.load(open(dpath, encoding="utf-8-sig"))
        olds = [k for k in d.get("libraries", {}) if k.lower().startswith(pkg.lower() + "/")]
        if not olds:
            continue
        old_key = olds[0]
        cur = old_key.split("/", 1)[1]
        if vkey(cur) >= vkey(want):
            say("skip", dpath[len(ROOT):], pkg, cur, "already >= %s" % want)
            continue
        if vkey(cur)[0] != vkey(want)[0] and pkg.lower() not in ALLOW_MAJOR:
            raise SystemExit("%s %s -> %s: major jump needs allowMajor" % (pkg, cur, want))
        z, sha512 = nupkg(pkg, want)
        new_key = "%s/%s" % (old_key.split("/", 1)[0], want)
        for tname in list(d["targets"]):
            t = d["targets"][tname]
            if old_key not in t:
                continue
            entry, newrt = t[old_key], {}
            for asset, meta in entry.get("runtime", {}).items():
                member = best_lib_member(z, asset, tfm)
                dst = os.path.join(folder, os.path.basename(asset))
                if member is None or not os.path.isfile(dst):
                    raise SystemExit("%s: no file for %s in %s %s" % (folder, asset, pkg, want))
                if open(dst, "rb").read() != z.read(member):
                    write_like(dst, z.read(member))
                    stage(dst)
                    changed += 1
                    say("library", dst[len(ROOT):], pkg, cur, want, member)
                # fileVersion stays as recorded: the host only uses it to pick
                # between two copies of one assembly, and there is one copy.
                newrt[member] = meta
            if "runtime" in entry:
                entry["runtime"] = newrt
            d["targets"][tname] = rename_key(t, old_key, new_key)
        lib = d["libraries"][old_key]
        if "sha512" in lib:
            lib["sha512"] = "sha512-" + sha512
        for k in ("path", "hashPath"):
            if k in lib:
                lib[k] = lib[k].replace(cur, want)
        d["libraries"] = rename_key(d["libraries"], old_key, new_key)
        write_like(dpath, (json.dumps(d, indent=2) + "\n").encode())
        stage(dpath)
        say("deps.json", dpath[len(ROOT):], old_key, "->", new_key)
    return changed


def main():
    os.makedirs(OUT, exist_ok=True)
    os.makedirs(DELTA, exist_ok=True)
    apps = find_apps()
    for a in apps:
        say("app", a[0][len(ROOT):], a[3], a[4])
    if not apps:
        raise SystemExit("no self-contained .NET app found")
    total = 0
    for fix in FIXES:
        for app in apps:
            if fix.startswith("runtime="):
                total += patch_runtime(app, fix.split("=", 1)[1])
            elif "==" in fix:
                name, want = fix.split("==", 1)
                total += patch_library(app, name, want)
            else:
                raise SystemExit("fix %r is neither runtime=X nor Name==X" % fix)
    say("result", "ok" if total else "FAILED", "%d files replaced" % total)
    open(os.path.join(OUT, "report.txt"), "w").write("\n".join(report) + "\n")
    sys.exit(0 if total else 1)


if __name__ == "__main__":
    main()
