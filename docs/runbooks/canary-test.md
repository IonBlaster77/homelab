# Canary test for risky images

Put a new Cilium or Longhorn image on one node, prove it there, then do the rest,
without waiting a day and reading logs by hand. The test is
`scripts/ops/canary/canary.py`; it needs only `kubectl` and Python.

```bash
scripts/ops/canary/canary.py check cilium-envoy talos5
```

Exit code 0 means PASS. Anything that can't be measured counts as a FAIL. WARN
lines don't stop a rollout, but read them: they are things only a person can judge.

## What it checks

| Part | Takes | What |
|---|---|---|
| Quick, Cilium | under 1 min | Every website through that node gives the same answer as through a node on the old image; DNS, the Kubernetes API, the internet, traffic to and from another node; **a page and a port that must be blocked stay blocked**; agent healthy, all nodes reachable, router session up |
| Quick, Longhorn (`storage`) | about 6 min | On a throwaway volume: create, write, grow, lose a copy and rebuild it, snapshot and restore, back up to the NAS and restore, move to another node. The data's checksum is compared after every step |
| Since the swap | 40 min, with one hourly backup | Restarts, new kinds of log errors, memory, CPU and disks against the nodes on the old image, volumes, alerts, etcd elections, and every volume in the backup |

It looks back in the metrics and logs, so a node that has run the image long
enough needs no extra wait. Why a backup must be in it: on 29 December 2026
Tetragon looked fine until just after the :30 backups, at 874 MiB of its 1 GiB limit.

## Which wait for which change

| Change | Wait |
|---|---|
| Updated system packages, the program itself unchanged | `check` passes on one node, then the rest, one at a time |
| New version of Cilium or Longhorn | `check`, then overnight on one node |
| Longhorn engine or instance manager | `storage`, then a day on a few unimportant volumes: they carry the data, and going back restarts apps |

The first control-plane node gets its own full `check`, even after all workers
pass. etcd runs there.

## What it can't show

- Slow faults, such as a memory leak over days. Alerts have to catch those.
- Longhorn managers must all change together, so one node proves little. Run
  `storage` before and `check longhorn-manager <all nodes>` after.
- Once every node has the new image, the test compares with the old pods' logs in
  Loki (10 days) and metrics instead. That is weaker: something that happens
  less often than that looks new.

## Rolling out a DaemonSet (Cilium agent or proxy)

1. Put the DaemonSet on `OnDelete`, so nothing restarts by itself. The `cilium`
   app is synced by hand: don't sync it until the end.
2. See what would happen, then do it:

   ```bash
   scripts/ops/canary/canary.py swap cilium-envoy talos5 <name:tag@sha256:...>
   scripts/ops/canary/canary.py swap cilium-envoy talos5 <name:tag@sha256:...> --yes
   ```

   It loads both images first, restarts that one pod, runs the quick tests and
   puts the old image back if any fails. The DaemonSet keeps the old image in its
   template, so any other restart also goes back to it. A proxy restart is about
   30 s without web traffic through that node, an agent restart about 15 s.
3. `check` on that node. PASS: next node. Workers first, then control planes, the
   etcd leader last.
4. All nodes done: put the image in Git, with `RollingUpdate`, and sync.

Going back later: delete the node's pod.

## When it is cut off

Its pods, network rule and volume have the label `homelab/canary-test` in
`argo-builds`. It deletes them, also when stopped with Ctrl-C. If some are left,
the next run refuses to start and prints the command to delete them.

## Changing the test

`COMPONENTS` at the top of the script lists what it knows. `known` holds log errors
that are normal, each with its reason; add one only after finding out why it is
harmless. The rules have tests without a cluster:
`python3 scripts/ops/canary/test_canary.py` (also in CI). To see the test fail on
purpose: `--gateway 192.0.2.1`.
