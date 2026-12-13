"""Upgrade PyPI packages inside a third-party image, in place (patch-python).

Runs inside the image being patched, with the image's own Python, as the one
RUN step of the patch build (workflowtemplate-patch-python.yaml). Only the
Python standard library and a pip wheel are used, so it works in slim images.

    python pyfix.py <pip wheel> <fixes file> "<allow-major names>"

fixes file: whitespace-separated entries.
  name==version  upgrade (the version that fixes all of that package's
                 Critical/High findings);
  -name          remove every copy, console scripts included: for tools the
                 app never runs, e.g. -pip when the image's pip is only there
                 from the base image (pip bundles its own copies of msgpack,
                 urllib3, certifi and setuptools' pkg_resources, which
                 scanners report against the image).
For each upgrade it:
  - finds every copy of the package in the image (each NAME-VER.dist-info
    folder: system site-packages, virtualenvs, bundled library folders);
  - downloads the wheel once per Python version (only prebuilt wheels; nothing
    is compiled) with the image's own pip-compatible tags;
  - in each folder where the installed version is lower: removes the old
    files listed in its RECORD, installs the new wheel into the same folder,
    keeps the old files' owner, and byte-compiles if the old copy was compiled;
  - never lowers a version, and refuses a major-version jump unless the name
    is in allow-major.
Then it checks: every changed package imports from its folder, and
`pip check` reports nothing that wasn't already reported before.
Report lines start with "PYFIX|" so the workflow can pick them out of the
build log. Any problem exits non-zero, and nothing is pushed.
"""
import csv
import hashlib
import os
import re
import shutil
import subprocess
import sys

PIP_WHEEL, FIXES_FILE = sys.argv[1], sys.argv[2]
ALLOW_MAJOR = {re.sub(r"[-_.]+", "-", n).lower() for n in (sys.argv[3] if len(sys.argv) > 3 else "").split()}
SKIP_TOP = {"/proc", "/sys", "/dev", "/tmp", "/run", "/.patch"}
WHEELS = "/tmp/pyfix/wheels"
ENV = dict(os.environ, PIP_NO_CACHE_DIR="1", PIP_DISABLE_PIP_VERSION_CHECK="1",
           PIP_NO_INPUT="1", PYTHONDONTWRITEBYTECODE="1")


def say(*parts):
    print("PYFIX|" + "|".join(str(p) for p in parts), flush=True)


def canon(name):
    return re.sub(r"[-_.]+", "-", name).lower()


def vkey(v):
    m = re.match(r"\d+(?:\.\d+)*", v)
    return tuple(int(x) for x in m.group(0).split(".")) if m else (0,)


def pip(*args, py=None):
    cmd = [py or sys.executable, os.path.join(PIP_WHEEL, "pip")] + list(args)
    r = subprocess.run(cmd, env=ENV, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    return r.returncode, r.stdout


def find_dists():
    """canonical name -> [(parent folder, dist-info name, version)]"""
    found, eggs = {}, {}
    for root, dirs, _ in os.walk("/", followlinks=False):
        if root == "/":
            dirs[:] = [d for d in dirs if "/" + d not in SKIP_TOP]
        for d in list(dirs):
            m = re.match(r"^(.+?)-([0-9][^-]*)\.(dist-info|egg-info)$", d)
            if m:
                (found if m.group(3) == "dist-info" else eggs).setdefault(
                    canon(m.group(1)), []).append((root, d, m.group(2)))
                dirs.remove(d)
    return found, eggs


def pyver_for(folder):
    m = re.search(r"/python(\d+\.\d+)/", folder + "/")
    return m.group(1) if m else "%d.%d" % sys.version_info[:2]


def pip_check():
    rc, out = pip("check")
    return set(l for l in out.splitlines() if l.strip() and "No broken requirements" not in l)


def remove_old(parent, distinfo, scripts_too=False):
    """Delete the files the old version's RECORD lists inside parent (and,
    with scripts_too, its console scripts and other files outside it)."""
    record = os.path.join(parent, distinfo, "RECORD")
    if not os.path.isfile(record):
        raise SystemExit("no RECORD in %s/%s: can't remove the old version safely" % (parent, distinfo))
    compiled, outside, dirs = False, [], set()
    with open(record, newline="") as fh:
        for row in csv.reader(fh):
            if not row:
                continue
            p = os.path.normpath(os.path.join(parent, row[0]))
            if not p.startswith(parent + os.sep):
                outside.append(row[0])  # console scripts etc.
                if scripts_too and (os.path.islink(p) or os.path.isfile(p)):
                    os.remove(p)
                continue
            compiled = compiled or p.endswith(".pyc")
            if os.path.islink(p) or os.path.isfile(p):
                os.remove(p)
            dirs.add(os.path.dirname(p))
    shutil.rmtree(os.path.join(parent, distinfo), ignore_errors=True)
    for d in sorted(dirs, key=len, reverse=True):
        while d.startswith(parent + os.sep) and os.path.isdir(d) and not os.listdir(d):
            os.rmdir(d)
            d = os.path.dirname(d)
    return compiled, outside


def top_level(parent, distinfo):
    tl = os.path.join(parent, distinfo, "top_level.txt")
    if os.path.isfile(tl):
        mods = [l.strip() for l in open(tl) if l.strip()]
    else:
        mods = set()
        for row in csv.reader(open(os.path.join(parent, distinfo, "RECORD"), newline="")):
            first = row[0].split("/")[0] if row else ""
            if first.endswith(".py"):
                mods.add(first[:-3])
            elif "/" in row[0] and not first.endswith((".dist-info", ".data")) and first != "..":
                mods.add(first)
        mods = sorted(mods)
    return [m.replace("/", ".") for m in mods if m and not m.startswith("_")]


def chown_tree(path, uid, gid):
    for root, dirs, files in os.walk(path):
        for n in dirs + files:
            os.lchown(os.path.join(root, n), uid, gid)
    os.lchown(path, uid, gid)


def main():
    fixes, removals = [], []
    for f in open(FIXES_FILE).read().split():
        if f.startswith("-"):
            removals.append((canon(f[1:]), f[1:]))
            continue
        name, _, ver = f.partition("==")
        if not ver:
            raise SystemExit("fix %r is not name==version" % f)
        fixes.append((canon(name), name, ver))
    say("python", sys.executable, "%d.%d.%d" % sys.version_info[:3])
    found, eggs = find_dists()
    before = pip_check()
    changed, failed, removed = [], False, 0

    for cn, name in removals:
        locs = found.get(cn, [])
        if not locs:
            say("error", name, "to remove, but not found as a .dist-info")
            failed = True
        for parent, distinfo, cur in locs:
            _, outside = remove_old(parent, distinfo, scripts_too=True)
            # Symlinks to the removed scripts (e.g. the python image's
            # pip -> pip3) would be left dangling: remove them too.
            gone = {os.path.normpath(os.path.join(parent, o)) for o in outside}
            for d in {os.path.dirname(g) for g in gone}:
                for n in (os.listdir(d) if os.path.isdir(d) else []):
                    lp = os.path.join(d, n)
                    if os.path.islink(lp) and not os.path.exists(lp) and \
                            os.path.normpath(os.path.join(d, os.readlink(lp))) in gone:
                        os.remove(lp)
                        outside.append(lp)
            say("removed", name, cur, parent, "with %d files outside it (scripts)" % len(outside))
            removed += 1

    for cn, name, ver in fixes:
        locs = found.get(cn, [])
        if not locs:
            say("error", name, "not found as a .dist-info" + (" (egg-info only: not handled)" if cn in eggs else ""))
            failed = True
            continue
        for parent, distinfo, cur in locs:
            if vkey(cur) >= vkey(ver):
                say("skip", name, cur, parent, "already >= %s" % ver)
                continue
            if vkey(cur)[0] != vkey(ver)[0] and cn not in ALLOW_MAJOR:
                say("error", name, cur, parent, "major jump to %s needs allowMajor" % ver)
                failed = True
                continue
            pyv = pyver_for(parent)
            wdir = os.path.join(WHEELS, pyv)
            os.makedirs(wdir, exist_ok=True)
            rc, out = pip("download", "--no-deps", "--only-binary=:all:", "--python-version", pyv,
                          "-q", "-d", wdir, "%s==%s" % (name, ver))
            if rc:
                say("error", name, ver, "no wheel for Python %s: %s" % (pyv, out.strip().splitlines()[-1:]))
                failed = True
                continue
            st = os.stat(os.path.join(parent, distinfo, "METADATA"))
            compiled, outside = remove_old(parent, distinfo)
            stage = "/tmp/pyfix/stage/%s-%s" % (cn, abs(hash(parent)))
            rc, out = pip("install", "--no-deps", "--no-index", "--find-links", wdir, "--only-binary=:all:",
                          "--python-version", pyv, "--no-compile", "--target", stage, "-q", "%s==%s" % (name, ver))
            if rc:
                raise SystemExit("install of %s==%s failed after removing the old copy:\n%s" % (name, ver, out))
            new_items = []
            for item in sorted(os.listdir(stage)):
                if item == "bin":
                    continue  # console scripts: the old ones stay and call the new code
                src, dst = os.path.join(stage, item), os.path.join(parent, item)
                if os.path.isdir(src):
                    shutil.copytree(src, dst, symlinks=True, dirs_exist_ok=True)
                else:
                    shutil.copy2(src, dst)
                chown_tree(dst, st.st_uid, st.st_gid) if os.path.isdir(dst) else os.lchown(dst, st.st_uid, st.st_gid)
                new_items.append(dst)
            if compiled:
                subprocess.run([sys.executable, "-m", "compileall", "-q"] + new_items, check=False)
            whl = [w for w in os.listdir(wdir) if canon(w.split("-")[0]) == cn]
            sha = hashlib.sha256(open(os.path.join(wdir, whl[0]), "rb").read()).hexdigest() if whl else "?"
            new_di = [d for d in os.listdir(parent) if canon(d.split("-")[0]) == cn and d.endswith(".dist-info")]
            say("changed", name, cur, ver, parent, whl[0] if whl else "?", "sha256:" + sha,
                "scripts left: %d" % len([o for o in outside if "/bin/" in o]))
            changed.append((name, parent, new_di[0] if new_di else None))

    for name, parent, di in changed:
        mods = top_level(parent, di) if di else []
        for m in mods:
            code = "import sys; sys.path.insert(0, %r); import %s" % (parent, m)
            r = subprocess.run([sys.executable, "-c", code], env=ENV,
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            say("import", name, m, parent, "ok" if r.returncode == 0 else "FAILED: " + r.stdout.strip().splitlines()[-1])
            failed = failed or r.returncode != 0

    after = pip_check()
    for line in sorted(after - before):
        say("pip-check-new", line)
    for line in sorted(before - after):
        say("pip-check-fixed", line)
    failed = failed or bool(after - before)
    if not changed and not removed:
        say("error", "nothing changed")
        failed = True
    say("result", "FAILED" if failed else "ok", "%d package copies upgraded, %d removed" % (len(changed), removed))
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
