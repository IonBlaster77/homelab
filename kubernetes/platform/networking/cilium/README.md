# Cilium

The cluster's network. Cilium (eBPF) gives every pod its network and enforces
the `CiliumNetworkPolicy` rules, replaces kube-proxy, hands out and announces
**every LoadBalancer IP** on the LAN, implements the **Gateway API** behind the
shared Gateway, and provides Hubble for watching network flows.

If Cilium breaks, *everything* breaks at once: pod networking, AdGuard DNS
(10.77.20.53), the Gateway (10.77.20.60) and therefore remote access.

| | |
|---|---|
| **URL** | Hubble UI at https://hubble.jupitertech.net (via the Gateway) |
| **Chart** | Upstream `cilium` **1.20.4**, vendored in `chart/charts/` inside an umbrella chart |
| **Namespace** | `kube-system` (Helm release `cilium`, installed at bootstrap and adopted by Argo CD) |
| **Sync** | **Manual.** Nothing here changes the cluster until someone syncs this app |
| **Depends on** | Talos (KubePrism on localhost:7445), Gateway API CRDs |

## Files

| File | What it is |
|---|---|
| `app.yaml` | Argo CD Application, **manual sync**, two sources: `chart/` and this folder. Server-Side Apply plus a long, deliberate `ignoreDifferences` list |
| `chart/` | Umbrella chart: `Chart.yaml`/`Chart.lock` (cilium 1.20.4), the vendored `charts/cilium-1.20.4.tgz`, and `values.yaml` (all settings under `cilium:`) |
| `kustomization.yaml` | Lists this folder's own manifests (not `chart/`) |
| `ciliumloadbalancerippool.yaml` | `homelab-pool`: 10.77.20.50–99 for LoadBalancer Services (with the VLAN 20 address map) |
| `ciliuml2announcementpolicy.yaml` | How those IPs are announced on the LAN (ARP from one node per IP) |
| `ciliumbgp.yaml` | BGP peering to the MikroTik (BGP control plane v2: ClusterConfig, PeerConfig, Advertisement; see its comments) |
| `hubble-ui.yaml` | The Hubble UI, kept out of the chart so its backend can have probes. Compare with the chart's `templates/hubble-ui/` on each Cilium upgrade |
| `httproute-hubble.yaml`, `referencegrant-hubble.yaml` | `hubble.jupitertech.net` → Hubble UI |
| `issuer-hubble-ca.yaml` | cert-manager CA chain (self-signed Issuer → 10-year `hubble-ca` → CA Issuer) that signs Hubble's mTLS certs |

## Why an umbrella chart in git

Argo CD v3 fails to render charts from a Helm *repository* source with a
semver error ("improper constraint: HEAD"). A chart in git with a vendored
dependency and `Chart.lock` sidesteps it, and Argo CD never needs
helm.cilium.io at sync time.

## The two copies of the values

- `chart/values.yaml` is what Argo CD renders.
- `bootstrap/cilium-values.yaml` is what the bootstrap runbook uses for the
  very first `helm install`, before Argo CD exists.

They must hold the same settings (today they do: same keys, slightly
different order), with one deliberate exception: Hubble TLS (see Gotchas).
Change both together.

## Gotchas

- **Never sync this app casually.** Before any sync, `argocd app diff cilium`
  must show exactly what you intend. To change only the IP pool, L2/BGP
  policy or the Hubble route, sync just those resources
  (`argocd app sync cilium --resource cilium.io:CiliumLoadBalancerIPPool:homelab-pool`).
- **Upgrading Cilium:** bump `chart/Chart.yaml`, `helm dependency update`,
  commit the new `.tgz` + `Chart.lock` (delete the old `.tgz`), update
  `bootstrap/cilium-values.yaml` if values change, review the diff, then sync.
  Keep the Gateway API CRD version compatible.
- **Restart the agent and Envoy together.** Restarting `cilium` pods alone can
  leave Envoy's proxy port out of step (a known Cilium bug).
- **`k8sServiceHost: localhost:7445` (KubePrism)**, not the control-plane VIP:
  this is what lets the datapath come up after a full power cut.
- **Network policies use container ports**, and Gateway traffic carries the
  `ingress` identity (`fromEntities: ingress`).
- **Never ping a LoadBalancer IP**; it won't answer ICMP. Test the service port.
- **Hubble certs come from cert-manager** (since 2026-12). `hubble-server-certs`
  (every agent) and `hubble-relay-client-certs` are one-year Certificates from
  the `hubble-ca` Issuer (`issuer-hubble-ca.yaml`, 10-year CA), renewed at two
  thirds of their life. The agents and the relay reload them from disk, with
  no restart. Before that, Helm generated them once and `ignoreDifferences`
  hid the Secret data, so nothing renewed them.
- **Bootstrap is the deliberate exception.** `bootstrap/cilium-values.yaml`
  keeps the chart default (`hubble.tls.auto.method: helm`), because
  cert-manager doesn't exist yet when Cilium is installed. When Argo CD first
  syncs this app (bootstrap phase 8), the Hubble `Certificate`/`Issuer`
  resources fail until cert-manager is synced (phase 12b). Sync this app once
  more after that, then force the switch to `hubble-ca` (below).
- **Force a reissue after any switch to cert-manager.** cert-manager adopts an
  existing valid Secret as "up to date" without checking which CA signed it.
  The Helm-generated certs would stay until their first renewal, and only
  then move to `hubble-ca`. Do both Secrets together, so the agents and the
  relay end up on the same CA:

  ```bash
  kubectl -n kube-system delete secret hubble-server-certs hubble-relay-client-certs
  # cert-manager recreates them within seconds; running pods keep their files until then
  kubectl -n kube-system get secret hubble-server-certs -o jsonpath='{.data.tls\.crt}' \
    | base64 -d | openssl x509 -noout -issuer          # issuer=CN=hubble-ca.cilium.io
  cilium hubble port-forward & hubble status           # Connected Nodes: 6/6
  ```

  The relay logs "Keypair updated" and "Certificate authority updated", with
  no restart. Done this way on 2026-12-03 (#711); Hubble saw no gap.
- **Before a sync that stops rendering a Secret Argo CD tracks**, remove the
  `argocd.argoproj.io/tracking-id` annotation from it if something else
  (here cert-manager) will own it, or the prune deletes it first.
