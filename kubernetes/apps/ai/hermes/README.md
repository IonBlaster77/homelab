# Hermes

[Hermes Agent](https://github.com/NousResearch/hermes-agent) from Nous
Research: a self-hosted AI agent with memory, a web UI and a CLI. It calls
hosted LLM APIs and uses the rest of `kubernetes/apps/ai/` as its tools:

| Tool | App | How |
|---|---|---|
| Web search | [searxng](../searxng/) | MCP bridge, bearer token |
| Read a URL | [crawl4ai](../crawl4ai/) | MCP over SSE, bearer token |
| Interactive browser | [playwright-mcp](../playwright-mcp/) | MCP over HTTP |
| Cluster/infra status (read-only) | [infra-mcp](../infra-mcp/) | MCP over HTTPS (internal CA), bearer token |
| Terminal / code execution | [research-worker](../research-worker/) | `terminal.backend: ssh` |

| | |
|---|---|
| **URL** | https://hermes.jupitertech.net (web UI, via the Gateway, behind Cloudflare Access) |
| **Image** | `nousresearch/hermes-agent`, pinned by tag and digest |
| **Namespace** | `hermes` (PSA `baseline`; was needed by the SSH sidecar removed 2026-11-07) |
| **Storage** | `hermes-data`, 10Gi Longhorn RWO: `~/.hermes` (config, memory, sessions); `hermes-webui-uv-cache`, 4Gi Longhorn RWO: the webui's uv download cache (disposable) |
| **Depends on** | The five tool apps above, Gateway, Longhorn, the sops-kustomize plugin, outbound internet for LLM APIs |

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application for this folder. Server-Side Apply |
| `kustomization.yaml` | Lists the manifests below |
| `namespace.yaml` | Namespace, PSA `baseline` |
| `serviceaccount.yaml`, `role.yaml`, `rolebinding.yaml` | The pod's ServiceAccount and its (namespace-scoped) role |
| `secret.sops.yaml` | `hermes-secret`: LLM API keys, MCP bearer tokens, SSH keys (SOPS/age encrypted) |
| `pvc.yaml` | `hermes-data`, `hermes-webui-uv-cache` |
| `configmap.yaml` | Base Hermes settings |
| `configmap-mcp-servers.yaml` | The MCP/terminal/approvals fragment merged into `config.yaml` at start |
| `deployment.yaml` | Init containers (config merge, setup steps) + `hermes-agent`, `hermes-webui`, all non-root as uid 10000 |
| `service-webui.yaml` | Web UI on 8787 |
| `httproute.yaml`, `referencegrant.yaml` | `hermes.jupitertech.net` → the web UI |
| `networkpolicy.yaml` | Default-deny; internet for LLM APIs; one egress rule per tool; Gateway and Homepage in |

## Matrix

Hermes is on Matrix as `@hermes:matrix.jupitertech.net` (gateway platform
`matrix`, settings `MATRIX_*` in `configmap.yaml`, token `MATRIX_ACCESS_TOKEN`
in `secret.sops.yaml`, synced into `.env` by `sync-env-secrets`).

- **#hermes** (in the Homelab space): answers every message; also its home
  room for scheduled output.
- **#alerts-critical:** every alert from `@alertbot` gets an automatic
  investigation, posted in that alert's thread (Summary / Investigation /
  Findings / Likely cause / Follow-ups), per the **alert-triage** skill
  (`configmap-skill-alert-triage.yaml`, mounted into the skills tree).
  Read-only: it diagnoses and plans, never changes anything. Repeats are
  cheap: the skill first checks `session_search` for an investigation of
  the same alert in the last 24h and, if there is one, replies in a few
  lines. Alertmanager re-sends a still-firing critical every 6h, grouped
  per alert (was 1h grouped by severity until 2026-11-21, which re-ran a
  full ~30-call investigation every hour and used up the ChatGPT weekly
  limit).
- **Quota:** everything runs on the ChatGPT/Codex subscription
  (`openai-codex`). Since 2026-11-21: default model gpt-6.2-sol at
  reasoning `high` and delegation gpt-6.1-terra at medium (both set in
  `configmap-mcp-servers.yaml`); the health review uses gpt-6.1-terra and
  the deals jobs use gpt-6-luna, both at medium (set per cron job). Per-model
  Codex credit rates are at learn.chatgpt.com/docs/pricing; cached input
  is most of Hermes' tokens, so compare that column first. Token use per session is in `~/.hermes/state.db` (`sessions`
  table: source, title, api_call_count, input/cache_read/output tokens).
- **#alerts-warning:** answers only when @mentioned. Warnings are covered
  by the **daily health review** instead (Hermes cron job, below).
- **Who can trigger it:** `@kmoorthy`, and `@alertbot` (critical alerts).
  Invites are only accepted from those two. The digest (an `m.notice`) is
  ignored. `MATRIX_APPROVAL_REQUIRE_SENDER=false` lets the owner answer
  approval prompts raised during alert-triggered turns.
- **Daily health review:** one cron job, `daily-health-review`
  (→ #log-digest), 08:30 Adelaide time all year (job timezone
  `Australia/Adelaide`, set 2026-12-14; it was 22:00 UTC before):
  warnings, restarts and error logs in one report, with every time in
  Adelaide time (a hard rule in the alert-triage skill since 1.5.0). It
  lives in Hermes' own state (`~/.hermes/cron`, on the PVC), not in git;
  `hermes cron list` shows
  it. Settings that matter: continuity on (sees its previous report),
  `enabled_toolsets` `[infra-mcp, skills, file, todo]` (cron always blocks
  terminal/code execution, so don't offer them), report must end with
  "End of daily health review." Model gpt-6.1-terra at reasoning medium
  since 2026-11-21 (on the sol/xhigh default it used ~36% of the quota).
  `daily-work-learning-content-check-in` was paused the same day. The old `daily-warning-review` job is
  paused, not deleted.
- **Hardware deals:** three cron jobs (→ #hermes), one per category, daily:
  `hardware-deals-gpus` 19:30, `hardware-deals-ram` 20:15 and
  `hardware-deals-storage` 21:00 UTC (06:00, 06:45 and 07:30 Adelaide in
  summer, an hour earlier in winter; live values from `hermes cron list`
  on 2026-12-14),
  continuity on, model gpt-6-luna at reasoning medium since 2026-11-21
  (was gpt-5.6-terra; Luna is the small model, ~20x cheaper, on trial: if
  reports misread prices or stop early, move them to gpt-6.1-terra). Each searches Australian prices for its part of the watchlist in
  the **hardware-deals** skill (`configmap-skill-hardware-deals.yaml`: RAM,
  DDR4/DDR5 SODIMM+UDIMM, DDR4 ECC RDIMM/LRDIMM, SSD/NVMe incl. ServerPartDeals enterprise SSDs,
  GPUs, with target prices; edit it there) and reports deals worth
  acting on. Posts a daily digest every day (deals first, a top 3 best value with direct links, then today's prices; a week in review on Mondays).
  `enabled_toolsets` `[searxng, crawl4ai, skills, file, todo]`; it keeps a
  price log per category in `/opt/data/hardware-deals/price-log-*.csv` (the file tools run on research-worker over SSH and only write under /opt/data; that path is its workspace PVC subdirectory hardware-deals). Look only: never
  buys, signs in or contacts sellers. Created by
  `restructure-tools/hermes-deals-cron-setup.sh`.
- **Fallback:** if that report hasn't arrived by 09:30 Adelaide time, the
  `log-digest` CronJob (monitoring namespace) posts plain error counts to
  #log-digest instead.
- Rooms are unencrypted (`MATRIX_E2EE_MODE=off`). Element X makes **direct
  messages encrypted by default**, so DMs to `@hermes` won't be readable:
  use the #hermes room.
- The token is a MAS compatibility token for device `hermes-gateway`
  (`mas-cli manage issue-compatibility-token hermes hermes-gateway`).

## Gotchas

- **`configmap-mcp-servers.yaml` is merged at startup, not live.** An init
  container deep-merges it into `~/.hermes/config.yaml` on the volume. After
  changing it, bump `hermes/config-fragment-rev` in `deployment.yaml` so the
  pod restarts and re-merges. The fragment is authoritative for `mcp_servers`.
- **Shell commands never run in this pod.** `terminal.backend: ssh` sends
  them to research-worker, which holds no secrets. This pod has the API
  keys, so local execution here would expose them.
- **Tokens are duplicated across namespaces.** `CRAWL4AI_AUTH_TOKEN`,
  `SEARXNG_MCP_AUTH_TOKEN`, `INFRA_MCP_AUTH_TOKEN` and the research-worker
  SSH key must match the copies in those apps' secrets. Rotate in pairs.
- **The internet egress rule excludes cluster and LAN ranges**, so a
  confused or prompt-injected agent can't reach the API server or the
  management VLAN. Each in-cluster tool gets its own explicit rule.
- **Restart by deleting the pod**, never `kubectl rollout restart`.
