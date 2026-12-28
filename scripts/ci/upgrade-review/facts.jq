# Facts about one app's rendered manifests, for upgrade-review.sh to compare
# between base and PR. Input: array of Kubernetes objects. Output: array of
# {c: category, k: key, v: value[, info]}.
#
#   image      k "<object> <container>"   v image reference
#   template   k "<object>"               v pod template (JSON), info: kind/strategy/replicas
#                                         (CNPG Cluster: the fields that roll its pods)
#   immutable  k "<object> <field>"       v field value (JSON); changes Argo CD can't apply in place
#   security   k "<object>"               v one fact line; compared as a set (added / removed)
#   state      k "<object>"               v kind of persistent state (PVC, StatefulSet volumes, CNPG database)
#
# Object keys are Kind/namespace/name (Kind/name when cluster-scoped).

def id: "\(.kind)/\(if .metadata.namespace then .metadata.namespace + "/" else "" end)\(.metadata.name)";
def hook: (.metadata.annotations // {}) | has("argocd.argoproj.io/hook") or has("helm.sh/hook");
def tmpl:
  if .kind == "CronJob" then .spec.jobTemplate.spec.template
  elif (.kind | IN("Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job")) then .spec.template
  else null end;
def pod: if .kind == "Pod" then .spec else (tmpl | if . then .spec else null end) end;
def allcontainers: ((.initContainers // []) + (.containers // []))[];
# CloudNativePG databases: the operator makes the pods, so the image is in
# spec.imageName (or a catalog), not in a pod template.
def cnpg: .kind == "Cluster" and ((.apiVersion // "") | startswith("postgresql.cnpg.io/"));
# JSON with sorted keys: the same settings listed in another order (a chart
# moved from Helm to Kustomize rendering) are not a change.
def canon: walk(if type == "object" then to_entries | sort_by(.key) | from_entries else . end) | tojson;
def core: if . == "" then "core" else . end;

[ .[] | select(type == "object" and .kind != null and .metadata.name != null) | id as $id | . as $o
  | ($o | pod) as $p
  | (
      # images
      ( if $p then $p | allcontainers | {c: "image", k: "\($id) \(.name)", v: .image} else empty end ),
      ( if ($o | cnpg) and $o.spec.imageName then
          {c: "image", k: "\($id) postgres", v: $o.spec.imageName}
        else empty end ),

      # pod template, to tell which workloads restart
      ( ($o | tmpl) as $t
        | if $t and ($o | hook | not) then
            { c: "template", k: $id, v: ($t | canon),
              info: { kind: $o.kind,
                      strategy: (if $o.kind == "Deployment" then ($o.spec.strategy.type // "RollingUpdate")
                                 elif ($o.kind | IN("StatefulSet", "DaemonSet")) then ($o.spec.updateStrategy.type // "RollingUpdate")
                                 else null end),
                      replicas: (if ($o.kind | IN("Deployment", "StatefulSet", "ReplicaSet")) then ($o.spec.replicas // 1) else null end),
                      maxSurge: (if $o.kind == "Deployment" then ($o.spec.strategy.rollingUpdate.maxSurge // "25%") else null end) } }
          else empty end ),

      # CNPG databases restart when these change
      ( if ($o | cnpg) then
          { c: "template", k: $id,
            v: ({i: $o.spec.imageName, c: $o.spec.imageCatalogRef, r: $o.spec.resources} | canon),
            info: { kind: "CNPG",
                    strategy: ($o.spec.primaryUpdateMethod // "restart"),
                    replicas: ($o.spec.instances // 1),
                    maxSurge: null } }
        else empty end ),

      # fields the API server refuses to change in place
      ( if ($o.kind | IN("Deployment", "StatefulSet", "DaemonSet", "ReplicaSet")) then
          {c: "immutable", k: "\($id) spec.selector", v: ($o.spec.selector | canon)}
        else empty end ),
      ( if $o.kind == "StatefulSet" then
          {c: "immutable", k: "\($id) spec.volumeClaimTemplates", v: ([$o.spec.volumeClaimTemplates[]? | {n: .metadata.name, s: .spec}] | canon)},
          {c: "immutable", k: "\($id) spec.serviceName", v: ($o.spec.serviceName | canon)},
          {c: "immutable", k: "\($id) spec.podManagementPolicy", v: (($o.spec.podManagementPolicy // "OrderedReady") | canon)}
        else empty end ),
      ( if $o.kind == "Job" and ($o | hook | not) then
          {c: "immutable", k: "\($id) spec.template", v: ($o.spec.template | canon)}
        else empty end ),
      ( if $o.kind == "PersistentVolumeClaim" then
          {c: "immutable", k: "\($id) spec.storageClassName/accessModes/volumeName",
           v: ({a: $o.spec.accessModes, s: $o.spec.storageClassName, n: $o.spec.volumeName} | canon)}
        else empty end ),
      ( if $o.kind == "Service" and (($o.spec.clusterIP // "") != "") then
          {c: "immutable", k: "\($id) spec.clusterIP", v: ($o.spec.clusterIP | canon)}
        else empty end ),
      ( if ($o.kind | IN("ConfigMap", "Secret")) and $o.immutable == true then
          {c: "immutable", k: "\($id) data (immutable: true)", v: ([$o.data, $o.binaryData, $o.stringData] | canon)}
        else empty end ),

      # persistent state, for the rollback cost
      ( if $o.kind == "PersistentVolumeClaim" then {c: "state", k: $id, v: "PVC"} else empty end ),
      ( if $o.kind == "StatefulSet" and (($o.spec.volumeClaimTemplates // []) | length > 0) then
          {c: "state", k: $id, v: "StatefulSet volumes"} else empty end ),
      ( if ($o | cnpg) then
          {c: "state", k: $id, v: "CNPG database"} else empty end ),

      # security-relevant facts, compared as a set
      ( ( ( if $p then
            ( if $p.hostNetwork == true then "hostNetwork" else empty end ),
            ( if $p.hostPID == true then "hostPID" else empty end ),
            ( if $p.hostIPC == true then "hostIPC" else empty end ),
            ( $p.volumes[]? | select(.hostPath) | "hostPath volume \(.hostPath.path)" ),
            ( if $p.securityContext.runAsUser == 0 then "pod runAsUser 0" else empty end ),
            ( if $p.securityContext.runAsNonRoot == true then "pod runAsNonRoot" else empty end ),
            "serviceAccount \($p.serviceAccountName // "default")",
            ( $p | allcontainers | . as $c
              | "container \($c.name)",
                ( if $c.securityContext.privileged == true then "\($c.name): privileged" else empty end ),
                ( if $c.securityContext.allowPrivilegeEscalation == true then "\($c.name): allowPrivilegeEscalation true" else empty end ),
                ( $c.securityContext.capabilities.add[]? | "\($c.name): adds capability \(.)" ),
                ( if $c.securityContext.runAsUser == 0 then "\($c.name): runAsUser 0" else empty end ),
                ( if $c.securityContext.readOnlyRootFilesystem == true then "\($c.name): readOnlyRootFilesystem" else empty end ),
                ( $c.ports[]? | "\($c.name): port \(.containerPort)/\(.protocol // "TCP")\(if .hostPort then " hostPort \(.hostPort)" else "" end)" ) )
          else empty end ),
          ( if ($o.kind | IN("Role", "ClusterRole")) then
              $o.rules[]?
              | "rule \((.apiGroups // []) | map(core) | join(",")) \((.resources // .nonResourceURLs // []) | join(","))\(if (.resourceNames // []) | length > 0 then " names=" + (.resourceNames | join(",")) else "" end) verbs=\((.verbs // []) | join(","))"
            else empty end ),
          ( if ($o.kind | IN("RoleBinding", "ClusterRoleBinding")) then
              $o.subjects[]? as $s
              | "binds \($o.roleRef.kind)/\($o.roleRef.name) to \($s.kind)/\(if $s.namespace then $s.namespace + "/" else "" end)\($s.name)"
            else empty end )
        ) | {c: "security", k: $id, v: .} )
    )
]
