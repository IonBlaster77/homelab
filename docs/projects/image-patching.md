# Patching third-party images ourselves (pilot)

Started 2026-11-29. Goal: stop waiting on upstream for vulnerabilities that
are already fixed in the image's own Linux distribution. We rebuild the image
with just those packages updated, keep everything else as upstream shipped it,
and roll back with a git revert if anything breaks.

## How it works

1. **Per app, a `supply-chain/` folder** next to the app's manifests:
   - `<image>.patch.yaml`: the upstream image (tracked by Renovate), the
     patched image we run, how it was made, before/after counts, how to check
     it and how to roll back.
   - `<image>.packages.txt`: every OS package in the patched image
     (name + version). The SBOM in short form. (The operator's in-cluster
     SbomReports were turned off on 2026-12-04; Harbor can produce a full SBOM.)
   - `<image>.changes.txt`: what the patch changed (`-` upstream, `+` ours).
2. **The `patch-image` WorkflowTemplate** (Argo Workflows, namespace
   `argo-builds`, `kubernetes/platform/system/argo-workflows/`):
   - pulls the upstream image through Harbor's proxy cache;
   - Trivy lists its fixable OS-package vulnerabilities;
   - [Copacetic](https://github.com/project-copacetic/copacetic) (copa,
     v0.15.0, pinned by sha256) updates just those packages in rootless
     BuildKit, as one extra layer; user, entrypoint and app files stay as
     upstream built them;
   - pushes `registry.jupitertech.net/homelab/patched/<name>:<tag>-patched.<YYYYMMDD>`;
   - a verify step rescans both and prints before/after counts, any finding
     that is new in the patched image (must be none), every fixable finding
     still left at any severity, and the package changes. On GitHub the
     leftovers also show on the run's page. Clear them, or say why not in the
     recipe, before the image goes live: one rollout instead of several.
   Go programs get a second step, a rebuild from source with a newer Go and
   fixed libraries: the `patch-go` template ("Go programs" below).
3. **Switching an app** is a normal git change of its image reference (pinned
   by digest where the manifest allows). Argo CD rolls it out.
4. **Rollback**: point the image back at upstream (the `upstream` line in the
   patch file) and sync. Patches never change the app's version, so there are
   no one-way database migrations involved.

Run a patch (from WSL):

```bash
kubectl create -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Workflow
metadata: {generateName: patch-<name>-, namespace: argo-builds}
spec:
  workflowTemplateRef: {name: patch-image}
  arguments:
    parameters:
      - {name: source, value: registry.jupitertech.net/dockerhub/<repo>:<tag>}
      - {name: target, value: registry.jupitertech.net/homelab/patched/<name>:<tag>-patched.<YYYYMMDD>}
      # Only when copa fails on a known false "lower than required"
      # (see "Copa false failures" below):
      # - {name: ignoreErrors, value: "true"}
EOF
```

## When upstream releases a new version

Renovate tracks `upstreamImage` (full `<repo>:<tag>`) in the patch file (the
"Patched third-party images" customManager) and opens a PR that changes only
that line. Before merging:
run the workflow for the new version, then put the new patched image (and its
packages/changes files) into the same PR. A merged bump without a new patched
image changes nothing that runs, so the app silently stays on the old version
until it is patched. If the patch record has a `goRebuild:` section, re-run
patch-go too, with its inputs updated for the new release (commit, build
strings, the binary's Go version, which fixes are still needed). Automating this step (a nightly CronWorkflow that patches
and raises the PR) needs a GitHub credential for the workflow; not done yet.

## What copa can and can't fix

| Package type | In our images (2026-11-28) | Copa |
|---|---|---|
| OS packages: Debian, Ubuntu, Alpine, SUSE, Red Hat family | most fixable C/H | Yes, report-driven |
| OS packages: Photon (Harbor) | ~460 | No: our own `patch-photon` template ("Photon OS images") |
| Python / Node libraries | ~220 | Experimental (`COPA_EXPERIMENTAL=1 --pkg-types library`); most likely to break the app |
| Go binaries / Go stdlib | ~110 | Experimental rebuild only |
| .NET (Sonarr, Radarr, Jellyfin's own code) | ~85 | No |

Pilot results, 2026-11-29 (fixable Critical/High, before -> after; nothing
new introduced):

| Image | Before | After | What's left |
|---|---|---|---|
| jellyfin/jellyfin 10.11.11 | 165 | 23 | .NET libraries |
| music-assistant/server 2.10.14 | 187 | 48 | Python and Go |
| longhornio/longhorn-ui v1.13.0 | 14 | 0 | |

## Copa false failures

After installing the updates, copa checks each package's new version
against the "fixed version" in the Trivy report and fails the whole patch
if one is lower. Trivy takes Debian's fixed version from the *source*
package. Most binary packages share that version, but some carry their own.
Then copa compares two different numbering schemes and calls a correctly
updated package "lower than required".

First seen 2026-12-11 on Music Assistant 2.10.16 (#866), after Debian's
Samba 4.22.11 security update. Both packages had been updated to that build:

```
downloaded package libtalloc2:amd64 version 2:2.4.3+samba4.22.11+dfsg-0+deb13u2 lower than required 2:4.22.11+dfsg-0+deb13u2 for update
downloaded package libtdb1:amd64 version 2:1.4.13+samba4.22.11+dfsg-0+deb13u2 lower than required 2:4.22.11+dfsg-0+deb13u2 for update
```

(libwbclient0, from the same source, shares Samba's version and passed.)
Other Debian packages built this way can fail the same way (e.g. other
Samba libraries, or anything with a `+<source><version>` suffix).

Fix: run the workflow with `ignoreErrors: "true"`. In OS mode copa's
`--ignore-errors` only turns this after-install check into warnings
(copa v0.15.0 `validateDebianPackageVersions`): a failed `apt-get install`
still fails the patch. Two checks replace it:

1. The end of the patch log lists every ignored error ("copa errors
   ignored"). Each must be this kind of mismatch: the downloaded version
   contains the fixed source version (`+samba4.22.11` vs `4.22.11`).
   Anything else, such as "lower than currently installed", is a real
   failure: don't use the image.
2. The verify step must show the fixable count down as usual and no new
   findings. Trivy compares the source version, so it does see the
   package as fixed.

Copa upstream treats these as report/database mismatches (issue #559,
"use `--ignore-errors`"), so no fix is expected there.

## Rules

- **Not for anything that must start while Harbor is down.** Patched images
  live only in Harbor, inside this cluster, and the Talos registry fallback to
  the public registries doesn't apply to them. So: no Argo CD, Cilium, CNPG,
  Longhorn manager/engine/instance-manager, CoreDNS or Harbor itself until the
  patched images are also replicated off-cluster. Harbor copies every
  patched image (`homelab/patched/<name>`) to `ghcr.io/ionblaster77/patched/<name>`
  with the same digest (`scripts/ops/harbor-ghcr-replication.sh`; Harbor's own
  `harbor-*` images since 2026-12-12, naming rule in the Harbor README; all of
  them since 2026-12-14). A component that must start without Harbor
  references the `ghcr.io/...` name, pinned by digest: nodes pull it through
  Harbor's ghcr proxy and fall back to ghcr.io when Harbor is down. Since
  2026-12-15 every patched workload does this (Longhorn UI since its
  2026-12-19 re-patch), and new rollouts use the `ghcr.io/...` name. The packages are private: Harbor's
  ghcr proxy and every Talos node log in with a read-only token (Harbor
  README, "Copy of patched images on GHCR").
  A new digest is not in that proxy cache yet, so its first pull would come
  back down from GHCR over the internet. Every patch and build template
  therefore ends (onExit, when it pushed) with `warm-ghcr`: it waits for the
  GHCR copy, then pulls the image once through the proxy, so nodes get it over
  the LAN. Pass `warmCache: "false"` on intermediate steps of a multi-step
  patch (only the final image is deployed).
- OS packages only by default. Library patching and Go rebuilds (patch-go) are
  opt-in per image, and only with a real functional check. A Go rebuild only
  when the as-is rebuild matches upstream's binary byte for byte.
- Always pin the patched image by digest in the manifest when it allows it.
- **Watch a rebuilt image for 30+ minutes after rollout, memory included.**
  Compare its memory with the old image's (Prometheus
  `container_memory_working_set_bytes`), and check restarts and the last
  termination reason, not just Ready. The gluetun Go rebuild looked healthy
  for its first 2 minutes, then jumped to 4x memory and was OOMKilled
  (2026-12-12, "First use: gluetun" below).
- A patched image ages like any other: re-run the workflow when Trivy shows
  new fixable OS findings, or when upstream releases.

## Library patching and VEX: tested 2026-11-29

**Copa library mode** (`pkgTypes: os,library` in patch-image, copa
experimental) on Music Assistant 2.10.14 gained nothing over OS-only (fixable
Critical/High 48 either way):

- Python: MA's packages live in its own virtualenv (`/app/venv`), which copa
  doesn't support. It only pip-installed `certifi` into the system Python and
  skipped the rest.
- Go: `usr/local/bin/go-librespot` (42 of the 48) is a cgo binary. Copa's Go
  rebuild fails on missing libvorbis/libogg, and a failed rebuild fails the
  whole patch even with `--ignore-errors`. The `skipFiles` parameter leaves
  such binaries out.

Library mode is still worth a try for images that install Python with plain
pip into the system interpreter, npm apps without yarn/pnpm, or pure-Go
binaries. The image `homelab/patched/music-assistant-server:2.10.14-patched-lib.20261129`
was built for the test and is not deployed.

**Trivy VEX Hub** (`--vex repo`, github.com/aquasecurity/vexhub) suppressed
nothing on 14 of our images (Music Assistant, Jellyfin, Harbor, Hermes,
Paperclip, Sonarr, sops, CNPG Postgres, Loki, Argo CD, four Longhorn
components). The hub covers about 57 projects, mostly Rancher/Harvester, last
updated 2026-03. Longhorn is in it, but its statements don't touch the SUSE
packages that make up Longhorn's remaining findings. Not enabled; recheck if
projects we run start publishing VEX.

## Go programs: rebuild from source (patch-go), since 2026-12-13

Copa only updates OS packages. Vulnerabilities in a Go program itself (its Go
version's standard library, or the Go libraries compiled into it) wait for
upstream to rebuild. The `patch-go` WorkflowTemplate
(`kubernetes/platform/system/argo-workflows/workflowtemplate-patch-go.yaml`)
does that rebuild ourselves with Go's own tools (`go get`, `go mod tidy`,
`go mod verify`, `go build`, `go test`), and puts the new binary into the image
in place of the old one, as one layer.

1. **As-is rebuild first.** It builds the program from the commit the image was
   built from, with upstream's Go version and build command. The result must be
   byte-identical to the binary in the upstream image, or nothing is pushed.
   That proves the recipe is upstream's own, so the patched binary differs only
   by the changes listed.
2. **Patched build.** Same source and command, with a newer Go and each library
   in `fixes` raised to at least that version (never lowered: one bump often
   raises another). Go checks every download against its public checksum
   database (sum.golang.org).
3. **Tests.** Upstream's own tests run on both builds. A package that fails
   only in the patched build is retried three times; if it fails every time,
   nothing is pushed. Failures shared with the as-is build are the build
   sandbox (no network etc.) and are only reported.
4. **Image.** `base` (usually our OS-patched copy) plus the new binary.
   Timestamps are fixed to `sourceDateEpoch`, so a re-run gives the same image
   digest. A verify step then scans base and target like patch-image's.

Every input is in the app's patch record under `goRebuild:` (commit by full
SHA, images by digest, exact `fixes`), and those are the template's
parameters. `push: "false"` builds everything without pushing, to check
reproducibility.

**Finding the inputs** (once per app and upstream release):

- Source: the image's `org.opencontainers.image.revision` label, checked
  against the release tag; `org.opencontainers.image.source` for the repo.
- Go version in the binary, CGO, `-trimpath`: `go version -m <binary>` (or
  extract the binary with `crane export <image> - | tar -x <path>`).
- Build command: upstream's Dockerfile at that commit. With `-trimpath`, Go
  doesn't record `-ldflags` in the binary, but the `-X` strings (version,
  commit, date) can be read from it with `strings`.

**Choosing the fixes** from Trivy's report of the upstream image:

```bash
trivy image -q --scanners vuln -f json <upstream image> | jq -r '
  [.Results[] | select(.Type=="gobinary") | .Vulnerabilities[]?
   | select((.FixedVersion // "") != "")] | group_by(.PkgName)[]
  | "\(.[0].PkgName) \(.[0].InstalledVersion): \([.[].FixedVersion] | unique | join(" | "))"'
```

- A library: the HIGHEST fixed version over all its findings, not the first
  one. If that is a pseudo-version (an untagged commit, `v0.58.1-0.2026...`),
  use the next tagged release (`https://proxy.golang.org/<module>/@v/list`).
- `stdlib` (the Go version): the lowest Go line that appears in every
  finding's fix list, at its newest patch release with a `golang` image. A
  Go line past end of support gets no fixes, so this can mean a minor jump.
- By default, only libraries with Critical/High findings. Every extra bump is
  one more chance to break the program (descheduler, below); low and medium
  findings can wait for upstream.
- List the fixes lowest-level first (e.g. x/crypto before x/net, a library
  before the libraries that use it), so a later bump can only raise an
  earlier one.

**What can go wrong**

- A library may need a newer Go than the program declared. `go get` then
  raises the `go` line in go.mod, and the binary takes on the newer Go
  release's default behaviour (Go keeps old behaviour only for programs that
  declare the old version). The go.mod change in the build log shows it.
- A newer library may change its API. Then the build or a test fails and
  nothing is pushed.
- A newer library may also change behaviour the program relies on while
  everything still compiles. Upstream's tests are the only guard for that.
- Projects that keep their libraries in `vendor/`: patch-go runs
  `go mod vendor` after the bumps. Before 2026-12-13 its never-lower check
  silently stopped working in such repos after the first bump (fixed).
- Without `-trimpath`, source paths are compiled into the binary, so
  `workdir` must be upstream's exact build directory for the as-is rebuild
  to match.
- Programs with C code (cgo, e.g. Music Assistant's go-librespot) need their
  C libraries in the build image; not supported yet.

**First use: gluetun v3.41.3, 2026-12-13** (`kubernetes/apps/media/media-stack/qbittorrent/supply-chain/`):

- The as-is rebuild was byte-identical to upstream's binary in all four runs
  (two test workflows, two with this template). A pushed run and a
  `push: "false"` run gave the same image digest.
- Go 1.25.11 -> 1.26.12 (Go 1.25 is past end of support), x/net 0.47 ->
  0.64, x/crypto 0.45 -> 0.60, x/text 0.31 -> 0.44, x/sys 0.38 -> 0.50,
  klauspost/compress 1.18.1 -> 1.20.2, circl 1.6.1 -> 1.6.3. Fixable findings
  in the binary: 69 -> 0. The image: fixable Critical/High 56 (upstream) -> 5.
- x/net 0.64 needs Go 1.26, so gluetun's go.mod went from `go 1.25.0` to
  `go 1.26.0`. gluetun therefore runs with Go 1.26's defaults where 1.25
  differed (the `DefaultGODEBUG` an earlier test build carried:
  `cryptocustomrand`, `httpservecontentmaxranges`, `tlssecpmlkem`,
  `urlstrictcolons`). That is what upstream gets too once it moves to Go 1.26.
- Tests: `internal/healthcheck` fails in the sandbox on both builds (it dials
  localhost:0). `internal/natpmp` and `internal/portforward/service` failed
  now and then under Go 1.26.12, with gluetun's original libraries as well as
  the new ones, so not because of the library bumps (never seen with the
  as-is Go 1.25.11 build, over fewer runs). They are timing-sensitive UDP
  tests, and our gluetun (Mullvad, WireGuard) doesn't use port forwarding.
- A first try that pinned exact versions failed (`go get` conflict: the fixed
  x/crypto needs a newer x/sys than its own minimum fix), hence "raise only".
- **Incident, 2026-12-12/13.** About 2 minutes after its VPN came up, the
  rebuild's memory jumped from ~60Mi to 190-223Mi (the OS-only image ran at
  ~44Mi) and it was OOMKilled at its 256Mi limit. Each restart then failed on
  the first run's leftover WireGuard rule ("adding IPv6 rule ... file
  exists"), so qBittorrent had no VPN for ~8.5 hours. The post-rollout check
  had run inside those first 2 minutes. #916 fixed it forward: before each
  start, eth0's IPv6 address and routes are flushed (gluetun is then
  IPv4-only) and leftover rules deleted. The jump never came back (15-hour
  soak: max 56Mi, no restarts). The cause is unknown: the failed run was the
  only one with IPv6 set up; Go 1.26's defaults or a bumped library are the
  other candidates. Memory is now 64Mi request / 512Mi limit (2026-12-14), so
  a repeat runs instead of crashlooping. Details:
  `supply-chain/gluetun.patch.yaml` (`incident`).

**Second use: descheduler v0.37.0, 2026-12-13** (`kubernetes/platform/system/descheduler/supply-chain/`):

- Upstream's latest release, built with Go 1.26.0. Fixable Critical/High:
  28 (26 Go standard library, 2 x/net). The image is `FROM scratch`, so the
  Go binary is the whole image and there is no OS patch.
- The as-is rebuild was byte-identical to upstream's binary. Recipe: upstream's
  Dockerfile (`golang:1.26.0`, workdir `/go/src/sigs.k8s.io/descheduler`, no
  `-trimpath`) and its Makefile's `go build`, with the `-ldflags` recorded in
  upstream's binary.
- First run: also raised OpenTelemetry 1.44 -> 1.47 for its low and medium
  findings. SDK 1.45+ reports semantic-conventions schema v1.43.0, which
  conflicts with the v1.41.0 schema descheduler's tracing declares, so setting
  up tracing fails. Upstream's `pkg/tracing` test caught it on every retry,
  and nothing was pushed. The second run left OpenTelemetry alone.
- Second run: Go 1.26.0 -> 1.26.12, x/net 0.58 -> 0.64, x/crypto 0.56 -> 0.60
  (plus x/sync, x/sys, x/term, x/text as their requirements). go.mod's `go`
  line stayed 1.26.0, so default behaviour is unchanged. All unit tests passed
  on both builds. Fixable Critical/High 28 -> 0, any severity 68 -> 5 (the
  OpenTelemetry ones); nothing new.
- Functional check: a one-off `--dry-run` Job with the patched image and one
  with upstream's gave the same result (same plugins, same decision, 0
  evictions).

**Third use: Harbor core v2.16.0, 2026-12-23** (`kubernetes/platform/system/harbor/supply-chain/`):

- For CVE-2026-37236 (Critical, grpc-gateway), not fixed upstream, not even on
  `main`. Low real risk: Harbor only links the library through its
  OpenTelemetry exporter (tracing is off), and its API refuses the
  `X-HTTP-Method-Override` trick.
- Harbor's go.mod is in `src/`, and its API server code is generated by
  go-swagger at build time, which `go mod tidy` needs to see. Hence the
  template's `prepare` parameter, and `commit: "<sha>:src"` (BuildKit's
  syntax for one directory of a repo).
- The as-is rebuild was byte-identical to upstream's binary, with cgo (glibc
  only, so the plain Debian golang image is enough).
- Functional check before the rollout: the new image next to a throwaway
  Postgres and Valkey in one pod, the same API calls against the old and new
  image, answers compared.

Run a Go rebuild (from WSL); the values are the patch record's `goRebuild:`:

```bash
kubectl create -f - <<'EOF'
apiVersion: argoproj.io/v1alpha1
kind: Workflow
metadata: {generateName: patch-go-<name>-, namespace: argo-builds}
spec:
  workflowTemplateRef: {name: patch-go}
  arguments:
    parameters:
      - {name: upstream, value: "<upstream image>@sha256:..."}
      - {name: base, value: "<our OS-patched image>@sha256:..."}
      - {name: target, value: registry.jupitertech.net/homelab/patched/<name>:<tag>-patched.<YYYYMMDD>}
      - {name: binary, value: /path/in/image}
      - {name: repo, value: https://github.com/<owner>/<repo>.git}
      - {name: commit, value: "<full 40-character SHA>"}
      - {name: goImageAsIs, value: "registry.jupitertech.net/dockerhub/library/golang:<binary's Go>-alpine@sha256:..."}
      - {name: goImage, value: "registry.jupitertech.net/dockerhub/library/golang:<fixed Go>-alpine@sha256:..."}
      - {name: workdir, value: /src}
      # Only if code must be generated first (Harbor):
      # - {name: prepare, value: "<commands>"}
      - {name: build, value: "<upstream's go build command>"}
      - {name: output, value: <binary path written by build, relative to workdir>}
      - {name: fixes, value: "<module@version> ..."}
      - {name: sourceDateEpoch, value: "<unix time>"}
EOF
```

## Building on GitHub (since 2026-12-26)

Before a build starts, `scripts/ci/patch-recipe-names.sh` checks that `source` and
`patched` are for the same version as `upstreamImage`, so a new image can't get the
old version's name.

patch-go runs in two places from the same recipe: on the cluster, or on GitHub's
runners (free for public repos, up to 20 jobs at once, 4 CPUs and 16 GB each).
GitHub is the everyday choice when several images need rebuilding; the cluster is
the way to build when GitHub is unavailable.

```bash
scripts/ops/patch-go.sh github <recipe.patch.yaml>...   # push the branch first
scripts/ops/patch-go.sh import <run id>                 # into Harbor, then GHCR
scripts/ops/patch-go.sh local <recipe.patch.yaml>...    # on the cluster instead
```

- **One set of steps.** `scripts/ci/patch-go-github.sh` holds no build steps: it
  reads the scripts, images and settings from the cluster's WorkflowTemplates and
  only changes the image names (GitHub can't reach Harbor).
- **What isn't there:** patch-python and patch-dotnet, and recipes whose base is one
  of our own private images.
- **A recipe can have several steps.** `scripts/ci/patch-recipe-stages.sh <recipe>`
  lists them in the order they run. Each builds on the image from the step before,
  and only the last one gets the `patched` name. `github` and `local` both run the
  whole list:

  | Section | What it does |
  |---|---|
  | `osPatch: {}` | system packages (patch-image). `osPatch: {method: photon}`: patch-photon, for Harbor's images |
  | `build: {context: <folder>}` | a Dockerfile beside the recipe, starting `ARG BASE` |
  | `goRebuild: {...}` | Go programs from source. `goRebuild<Something>`: a second set from another project |
  | `finish: {context: <folder>}` | as `build`, but after the Go programs |

  Recipes without `goRebuild` name the upstream image, pinned by digest, in `source:`.
- **Rebuild when something new turns up** (a finding or an upstream version):
  1. New upstream version: scan it first, and go back to upstream if it has the fixes.
     Otherwise update `upstreamImage`, the digests and the commit.
  2. Raise the version in `fixes:` (Go), or in the recipe's Dockerfile. `osPatch`
     needs no change: it takes what is fixed on the day.
  3. Give `patched:` a new date (and no digest), push the branch, then run `github`
     with all the recipes at once and `import` with the run's id.
  4. Put the digest that `import` prints in `patched:` and in the app's manifest.
- **Images with almost nothing in them** (distroless: CoreDNS, the VPA recommender,
  kubectl): copa can't run the packages' install scripts there. `finish` puts the
  rebuilt program on the current distroless base instead.
- **Swapped libraries need a before-and-after check** in the Dockerfile: run the same
  small script on both and compare the output (Seerr, Nextcloud, Langfuse).
- **Our patched build tools.** The templates run our private copies of BuildKit and
  Trivy, which a runner can't pull. The script swaps in the upstream image from
  that tool's recipe.
- **Getting images in.** Builds stay on GitHub for 3 days. `import` checks each
  digest and pushes to Harbor from a short-lived pod that has the build pods' login;
  Harbor then copies it to GHCR, private, as for cluster builds.
- **Don't publish from GitHub for a new image name.** The package comes out public
  and can't be made private again (`patched/kyverno`, 2026-12-26). For names Harbor
  created, GitHub's token is refused (403).
- **Security.** Started by hand only. The job that compiles third-party code has a
  read-only token. Logs are public.
- **Not covered: no internet at all.** The cluster build still downloads source,
  Go modules and packages.

**First comparison, 2026-12-26:** Kyverno v1.20.0 built in both places gave the same
image digest (`sha256:e67da607...`), in about 18 minutes on GitHub and 40 on the
cluster. An image with the system-package step gets a different digest each time,
because that layer is rebuilt.

## Photon OS images (patch-photon)

Copa has no Photon OS support, and Harbor's images are all Photon 5. The
`patch-photon` WorkflowTemplate does the same job for them (from the
2026-12-12 pilot):

- **Which packages:** Trivy lists the packages with fixable OS findings, any
  severity (what copa would patch elsewhere). Only those, plus whatever they
  need, are updated.
- **How:** a `photon:5.0` tooling stage copies the image's filesystem to
  `/target` and runs `tdnf --installroot=/target update <packages>` from
  Photon's own repositories, GPG-checked. Harbor ships the repositories
  disabled, so they are enabled for this command only. Every file that is new
  or changed afterwards (package files, the rpm database, files rewritten by
  the packages' scripts) goes onto the unchanged upstream image as one extra
  layer, so user, entrypoint, environment and Harbor's own files stay
  upstream's.
- **Files left behind:** a file the new package version no longer ships
  can't be deleted by an added layer, so it stays (harmless: nothing points
  at it, and the rpm database no longer lists it). The build log counts and
  lists them; harbor-core's pilot had one, the old `libsqlite3.so.0.8.6`.
- **Checked before pushing:** Trivy scans the upstream image and the built
  image tarball. Any Critical/High finding in the result that upstream
  doesn't have stops the run, and nothing is pushed. Then crane pushes it.
- **Run it** (one Workflow per image; names per the Harbor README's naming
  rule, so every push is copied to GHCR):

  ```bash
  argo submit -n argo-builds --from workflowtemplate/patch-photon \
    -p source=registry.jupitertech.net/dockerhub/goharbor/harbor-core:v2.16.0@sha256:<digest> \
    -p target=registry.jupitertech.net/homelab/patched/harbor-core:v2.16.0-patched.<YYYYMMDD> \
    -p push=true
  ```

- **Leftovers are other package types.** On harbor-core, 87 fixable
  Critical/High went to 3, all Go libraries in Harbor's own binaries.

## Python packages (patch-python)

The `patch-python` WorkflowTemplate upgrades or removes PyPI packages inside a
third-party image (built 2026-12-14).

- **Most "Python" findings are pip's own copies.** pip bundles msgpack,
  urllib3, certifi and setuptools' `pkg_resources` (`pip/_vendor`), and
  scanners report them against the image with no file path. On 2026-12-14,
  30 of the lab's 46 Python Critical/High were these, in the base image's
  pip, which the app never runs: pgAdmin, k8s-sidecar, Synapse, Home
  Assistant, Music Assistant, authentik, nzbget, Bazarr. Removing pip clears
  them all. Upgrading pip (26.3.1) clears all but setuptools 70.3.0, which
  pip still bundles.
- **Entries** (`fixes`, space-separated):
  - `name==version`: upgrade every copy of the package to that version (the
    highest fixed version over its Critical/High findings);
  - `-name`: remove every copy, console scripts included. Only for tools the
    app never runs (check its entrypoint first; Home Assistant and Music
    Assistant install packages at runtime, so keep their pip).
- **How:** the patch is ONE RUN step on top of the upstream image, run by the
  image's own Python (`patch-python/pyfix.py`). It finds each copy by its
  `NAME-VER.dist-info` folder anywhere in the image (system site-packages,
  virtualenvs, bundled library folders like Bazarr's `bin/libs`), deletes the
  old version's files from its RECORD, and installs the new wheel into the
  same folder with the old files' owner. Deleted files become whiteouts, so
  the old version is really gone. The image's USER is set back afterwards.
- **Rules:** prebuilt wheels from PyPI only (nothing is compiled); never
  lowers a version; a major jump only for names in `allowMajor` (setuptools
  70 -> 78, oauthlib 3 -> 4 and soupsieve 2 -> 4 need it and a functional
  check).
- **Checked:** every changed package must import from its folder, and `pip
  check` must report nothing it didn't already report. Then Trivy compares
  upstream and the result; any new Critical/High stops the push.
- **Tools:** a static busybox (the image may have no shell) and pip's own
  wheel (pinned by sha256), bind-mounted for the RUN step only.
- **Pilots (2026-12-14, Trivy verify step):**
  - pgAdmin 9.20, `-pip` (the system pip; the app runs from `/venv` and its
    entrypoint never calls pip): 5 -> 0 Critical/High, 8 -> 0 at any
    severity. Built and pushed (`homelab/patched/pgadmin4:9.20-patched.20261214`).
  - Bazarr v1.6.2-ls376, certifi, dnspython, msgpack (musllinux cp312
    wheel), semver and urllib3 upgraded in `/app/bazarr/bin/libs`, all
    importing: 13 -> 6 (left: oauthlib and soupsieve major jumps, pip's
    setuptools, one OS package for copa). Not pushed.

## .NET apps (patch-dotnet)

The `patch-dotnet` WorkflowTemplate updates the .NET runtime and NuGet
libraries of self-contained .NET apps (built 2026-12-14): Radarr, Sonarr,
Prowlarr, Jellyfin. These apps carry their own copy of the runtime next to
their code, so a runtime CVE stays until upstream rebuilds.

- **Entries** (`fixes`): `runtime=<x.y.z>` (the newest patch release of the
  app's .NET, same major.minor) and/or `<NuGet id>==<version>`.
- **How:** a Python tooling stage works on a copy of the image's filesystem
  (`patch-dotnet/dnfix.py`); none of the app's code runs. In each app folder
  (`<app>.runtimeconfig.json` listing `includedFrameworks`), every file the
  runtime pack's `data/RuntimeList.xml` lists and the app already has is
  replaced from Microsoft's `Microsoft.NETCore.App.Runtime.<rid>` and
  `Microsoft.AspNetCore.App.Runtime.<rid>` packages on nuget.org. Every
  `*.deps.json` naming the old version is rewritten (keys, file versions),
  and so is `runtimeconfig.json`, so the host and scanners see the version
  that is really there. Changed files go onto the upstream image as one
  layer.
- **Rules:** same major.minor for the runtime; a file whose AssemblyVersion
  would change stops the build (a patch release never changes it); NuGet
  libraries same major unless `allowMajor`.
- **Pilot (2026-12-14):** Prowlarr 3.1.0.5799-ls172, `runtime=10.0.16`: 187
  + 141 runtime files replaced, 9 deps.json files rewritten, no AssemblyVersion
  change; 8 -> 0 Critical/High, 14 -> 0 at any severity. Not pushed yet.
- **Not handled:** shared-runtime images (`/usr/share/dotnet`, e.g.
  Recyclarr) and Sonarr's .NET 6 (out of support: 6.0.36 is the last
  release).

## Round 2, 2026-11-29

Patched and rolled out (fixable Critical/High, before -> after; nothing new
introduced), each checked after the switch:

| Image | Before | After | Check after rollout |
|---|---|---|---|
| nousresearch/hermes-agent v0.23.5 | 174 | 12 | Pod 2/2, Matrix whoami/sync/send from the new pod |
| home-assistant 2026.11.3 | 71 | 35 | Frontend answers, no ERROR in the log |
| linuxserver/sonarr 4.0.20.3014-ls329 | 27 | 12 | /ping OK, no errors |
| fredrikburmester/streamystats-job-server v2.22.3 | 18 | 0 | Scheduler and session poller started |
| fredrikburmester/streamystats-nextjs v2.22.3 | 19 | 12 | /api/health 200 |
| linuxserver/radarr 7.0.3.10918-ls328 | 11 | 4 | /ping OK, no errors |

Not rolled out: seerr v3.5.2 (its Critical/High are all npm, so the OS patch
changed nothing at that level; image built at homelab/patched/seerr).

Across both rounds: 9 apps, about 540 fixable Critical/High closed. A
Longhorn snapshot of Hermes' volume (pre-patch-hermes-202611290300) was taken
first; delete it once Hermes has run cleanly for a while.

## Round 3, 2026-11-29

Picked from the remaining images with fixable OS-package Critical/High (counted
by `packagePURL` type in the Trivy VulnerabilityReports). Patched and rolled out
(fixable Critical/High in Trivy's full scan, before -> after; nothing new
introduced), each checked after the switch:

| Image | Before | After | Check after rollout |
|---|---|---|---|
| jonasal/kea-dhcp4 3.2.1-alpine | 62 | 0 | Pod Running, management API answers (see note) |
| jonasal/kea-admin 3.2.1-alpine | 106 | 0 | Schema init container completed |
| nginxinc/nginx-unprivileged 1.31.7-alpine (Nextcloud) | 20 | 0 | status.php through nginx: installed, not in maintenance |
| library/nextcloud 35.0.3-fpm-alpine | 7 | 0 | `occ status` OK; cron job uses the same image |
| code.forgejo.org/forgejo/forgejo 17.0.2-rootless | 7 | 0 | /api/healthz pass (cache, database) |
| linuxserver/prowlarr 3.1.0.5799-ls170 | 6 | 0 | /ping 200 |
| linuxserver/bazarr v1.6.2-ls374 | 18 | 11 | UI 200; the rest is Python libraries |
| qmcgaw/gluetun v3.41.3 | 50 | 32 | VPN running, provider's public IP; the rest is gluetun's Go binary |

Notes:

- **Kea** received 0 DHCP packets and kea-db held no leases before or after
  the switch, so it isn't serving any clients at the moment. If it takes over
  DHCP later, remember patched images live only in Harbor (see Rules).
- **Nextcloud**: `image.tag` is now set in values.yaml, so the chart's
  appVersion no longer picks the Nextcloud version. Back on the upstream
  image since 2026-12-12 (see "Back to upstream"): Renovate bumps
  `image.tag` in values.yaml directly.
- **Forgejo** is pulled straight from code.forgejo.org (Harbor has no proxy
  for it); the chart's `image.fullOverride` carries the patched reference.
- **Not patchable: nshttpd/mikrotik-exporter 1.0.11.** Its base is Debian 9
  (stretch), end of life: its apt repositories return 404. Replacing the
  exporter is the only fix.

Package lists were made with a one-off Trivy pod in argo-builds, using the
same pinned image and `packages.tpl` as the verify step.

## Round 4, 2026-11-29: job images

| Image | Before | After | Where |
|---|---|---|---|
| curlimages/curl 8.23.0 | 32 | 0 | log-digest, Langfuse trace-retention, AdGuard dns-rewrites hook (one patch file: `monitoring/supply-chain/curl.patch.yaml`) |

- **postgres:19-alpine** (Kea's grafana-grants hook) only went 33 -> 26:
  the rest is in its Go binaries. The job only runs `psql`, so it now uses
  the patched kea-admin image instead (postgresql18-client, 0 findings).
  The patched postgres image is in Harbor but unused.
- Checked: the Kea grants hook and the AdGuard rewrites hook both completed
  on the new images.
- Also 2026-11-29: Paperclip scaled to 0 (project parked; ~90 Critical/High in
  its Node/Go libraries). paperclip-db and the PVC stay.
- The .txt files from rounds 3-4 were committed with mode 755 (copied from
  the Windows side); fixed in b5fb3bb6. Copy with plain `cat >` or chmod after.

## Round 2026-12-27: build tools, system packages, bundled libraries

Built on GitHub except Harbor's two Photon images. Fixable Critical/High in
upstream's image against ours: BuildKit 42 -> 0, crane 16 -> 0, ytdl-sub 11 -> 0,
Redis 9 -> 0, arr-dashboard 8 -> 0, curl 7 -> 0, Bazarr 7 -> 3, Alloy 3 -> 1,
Nextcloud 3 -> 0, Alpine 3 -> 0, Synapse 48 -> 2, Home Assistant 242 -> 4, Hermes
454 -> 27. The rest needs a major version of a library, which is upstream's call.

- **Look at where a finding lives before blaming the app.** `msgpack` and
  `urllib3` in several Python images were pip's own bundled copies: update pip, or
  remove it where nothing installs at run time. In Hermes many Node findings sat in
  node's spare npm, while PATH used a newer one.
- **Hermes records a digest of each tool folder** (`tools/facts.json`). Changing a
  folder means recording the new digest; `npm-pip/facts.py` does that and runs
  Hermes' own check before and after.
- **Delete a folder and put a link in its place in two `RUN` steps.** In one step the
  layer has no deletion marker, and Trivy keeps reporting the old files.
- **pnpm apps** (arr-dashboard): put the new package in place of the old one with its
  own dependencies in a nested `node_modules`, so nothing else moves.
- **ClickHouse was not patched:** its 11 findings were re-rated Medium by Ubuntu.
  Rescan before patching; a report can be days old.
- **A Redis restart leaves langfuse-worker stuck** ("Socket timeout"): `kubectl
  rollout restart -n langfuse deploy/langfuse-worker`.
- Failing tests in the crane and BuildKit builds: hard-coded checksums that change
  with the compression library, and tests that need to mount. Not compared with an
  unmodified build; checked instead with real build-image, patch-image, patch-photon
  and warm-ghcr runs.

## Second round 2026-12-27: Recyclarr, FlareSolverr, Playwright, Grafana, Longhorn UI

All built on GitHub. Fixable Critical/High in upstream's image against ours:
FlareSolverr 3352 -> 0, Recyclarr 9.3.0 9 -> 0, Grafana 8 -> 0, Longhorn UI 8 -> 0,
Playwright 22 -> 21 (npm's `tar` needs 8.x, which npm doesn't support yet).

- **Grafana's plugins are separate Go programs with their own signature.** The
  recipe rebuilds Prometheus and Loki from source; built with the original Go they
  are byte-identical to Grafana's. A patched one no longer matches its
  `MANIFEST.txt`, and Grafana then refuses the plugin, so the file is removed and
  `allow_loading_unsigned_plugins` names those two. Drop both once Grafana ships
  them with a fixed Go. Test with real queries: `/api/health` is ok even when both
  plugins are missing.
- **Code nothing runs can go.** FlareSolverr's Critical was in selenium-manager,
  Selenium's driver downloader, used only when no driver path is given.
- **Old ratings:** the cluster's reports keep a finding's old severity until the next
  scan. Ubuntu lowered several to Medium, which made 45 findings look patchable.

## Third round 2026-12-27: Hubble UI backend, Prowlarr, Langfuse, Alloy

All built on GitHub. Fixable Critical/High, upstream's image against ours: Hubble UI
backend 6 -> 0, Prowlarr 1 -> 0, Alloy 3 -> 0, Langfuse web 4 -> 3 (the rest needs new
major versions).

- **One library can be enough.** Prowlarr ships NuGet's own YamlDotNet file, so the fixed
  patch release replaces it (same assembly version) and the `.deps.json` files record it.
  Langfuse's finding was only in the Prisma migration tool: test it by running all
  migrations on an empty Postgres with both images and comparing the schemas.
- **Alloy builds from two Go modules.** `make alloy` brings `collector/go.mod` in line with
  the bumped root module. With upstream's own build image the unmodified rebuild is
  byte-identical, web page included.
- **DaemonSets on the control planes:** Alloy is a 158 MB download per node. Load it on
  talos1-3 one at a time first, with an etcd check in between.

## Back to upstream

When an upstream release already contains every OS fix our patch added, copa
finds nothing to update ("no package updates found") and pushes no image: the
build stops with "Nothing to patch". (In a recipe with more steps it carries on
from the unchanged image, so `osPatch` can stay.) Then the app goes back to the upstream image, pinned by digest, and its
`supply-chain/` folder is deleted, so Renovate tracks the `image:` line again.
Patch again later if Trivy shows new fixable OS findings.

| Date | Image | Why |
|---|---|---|
| 2026-12-10 | linuxserver/bazarr v1.6.2-ls376 | Upstream clean at OS level; the 12 remaining Critical/High are Bazarr's Python libraries |
| 2026-12-10 | curlimages/curl 8.24.0 | Upstream clean at OS level (log-digest, Langfuse trace-retention, AdGuard dns-rewrites hook) |
| 2026-12-10 | linuxserver/prowlarr 3.1.0.5799-ls172 | Upstream has 0 fixable Critical/High; copa found nothing to update |
| 2026-12-12 | library/nextcloud 35.0.4-fpm-alpine | Upstream has 0 fixable Critical/High (Alpine 3.25); copa found nothing to update |
| 2026-12-19 | jetstack/cert-manager controller, webhook, cainjector v1.22.0 | Upstream has 0 fixable Critical/High; our patch-go copies of 1.21.3 retired with the 1.22.0 upgrade |
| 2026-12-23 | linuxserver/prowlarr 3.2.1.5871-ls174 | Upstream ships .NET 10.0.16 and has no fixable OS findings; the one High left is its own YamlDotNet library (patched again since 2026-12-27, above) |
| 2026-12-25 | linuxserver/bazarr v1.6.3-ls378 | Upstream clean at OS level; the 7 fixable Critical/High left are Bazarr's bundled Python libraries |
| 2026-12-25 | linuxserver/adguardhome-sync v0.10.4-ls187 | Upstream has 0 Critical/High |
| 2026-12-25 | music-assistant/server 2.11.2 | 0 fixable Critical/High in OS packages; the 48 left are go-librespot and one Python library |
| 2026-12-26 | linuxserver/nzbget v26.3-ls278 | Upstream clean at OS level (busybox r35); the one fixable High left is a bundled setuptools, same as in our patched copy |
| 2027-01-02 | linuxserver/nzbget v26.3-ls279 | Upstream clean at OS level (Alpine 3.24.4); what is left is the setuptools false alarm |
