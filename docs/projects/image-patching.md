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
   - a verify step rescans both and prints before/after Critical/High, any
     finding that is new in the patched image (must be none) and the package
     changes.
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
until it is patched. Automating this step (a nightly CronWorkflow that patches
and raises the PR) needs a GitHub credential for the workflow; not done yet.

## What copa can and can't fix

| Package type | In our images (2026-11-28) | Copa |
|---|---|---|
| OS packages: Debian, Ubuntu, Alpine, SUSE, Red Hat family | most fixable C/H | Yes, report-driven |
| OS packages: Photon (Harbor) | ~460 | No: needs our own Containerfile with `tdnf update` |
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
  patched images are also replicated off-cluster. Since 2026-12-12 Harbor
  copies its own patched images (`homelab/patched/harbor-*`, naming rule in
  the Harbor README) to `ghcr.io/ionblaster77/patched/harbor-*` (same digest;
  `scripts/ops/harbor-ghcr-replication.sh`). Only those, to keep GHCR small;
  anything else that must start without Harbor (Longhorn core) needs its own
  filter in that script first. Such a component references the `ghcr.io/...`
  name, pinned by digest: nodes pull it through Harbor's ghcr proxy and fall
  back to ghcr.io when Harbor is down. The packages are private: Harbor's
  ghcr proxy and every Talos node log in with a read-only token (Harbor
  README, "Copy of patched images on GHCR").
- OS packages only by default. Library patching is opt-in per image, and only
  with a real functional check.
- Always pin the patched image by digest in the manifest when it allows it.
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

## Back to upstream

When an upstream release already contains every OS fix our patch added, copa
finds nothing to update ("no package updates found") and pushes no image. Then
the app goes back to the upstream image, pinned by digest, and its
`supply-chain/` folder is deleted, so Renovate tracks the `image:` line again.
Patch again later if Trivy shows new fixable OS findings.

| Date | Image | Why |
|---|---|---|
| 2026-12-10 | linuxserver/bazarr v1.6.2-ls376 | Upstream clean at OS level; the 12 remaining Critical/High are Bazarr's Python libraries |
| 2026-12-10 | curlimages/curl 8.24.0 | Upstream clean at OS level (log-digest, Langfuse trace-retention, AdGuard dns-rewrites hook) |
| 2026-12-10 | linuxserver/prowlarr 3.1.0.5799-ls172 | Upstream has 0 fixable Critical/High; copa found nothing to update |
| 2026-12-12 | library/nextcloud 35.0.4-fpm-alpine | Upstream has 0 fixable Critical/High (Alpine 3.25); copa found nothing to update |
