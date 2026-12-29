#!/bin/bash
# Internal: (re)create the throwaway Harbor pod smoke-harbor in argo-builds from
# the images in $1 (JSON). Called by run.sh, which sets WORK. Everything (database,
# Redis, storage, passwords) lives only in the pod and in $WORK.
set -euo pipefail
cd "$WORK"
[ -s sec ] || { for _ in 1 2 3 4 5; do openssl rand -hex 8; done; } > sec
[ -s key.pem ] || openssl genrsa -traditional -out key.pem 2048 2>/dev/null
mapfile -t S < sec; CS=${S[0]} JS=${S[1]} ADM=Aa1${S[2]} RP=${S[3]} KEY=${S[4]}
# shellcheck disable=SC2016 # bcrypt's own dollar signs
HT="harbor_registry_user:$(perl -e 'print crypt($ARGV[0],q($2b$10$abcdefghijklmnopqrstuu))' "$RP")"; [[ $HT == *'$2b$'* ]] || { echo "no bcrypt here"; exit 1; }
kubectl delete pod,cm -n argo-builds smoke-harbor --ignore-not-found --now
RD=redis://localhost:6379
cat > registry.yml <<Y
version: 0.1
log: {level: info, fields: {service: registry}}
storage: {filesystem: {rootdirectory: /storage}, cache: {layerinfo: redis}, delete: {enabled: true}, redirect: {disable: false}, maintenance: {uploadpurging: {enabled: true, age: 168h, interval: 24h, dryrun: false}}}
redis: {addr: "localhost:6379", db: 2, readtimeout: 10s, writetimeout: 10s, dialtimeout: 10s, pool: {maxidle: 100, maxactive: 500, idletimeout: 60s}}
http: {addr: ":5000", relativeurls: false, debug: {addr: ":8104", prometheus: {enabled: true, path: /metrics}}}
auth: {htpasswd: {realm: harbor-registry-basic-realm, path: /cfg/passwd}}
validation: {disabled: true}
compatibility: {schema1: {enabled: true}}
Y
cat > ctl.yml <<Y
---
protocol: "http"
port: 8082
log_level: info
registry_config: "/etc/registry/config.yml"
Y
cat > js.yml <<Y
protocol: "http"
port: 8081
worker_pool: {workers: 10, backend: "redis", redis_pool: {redis_url: "$RD/1", namespace: "harbor_job_service_namespace", idle_timeout_second: 3600}}
job_loggers: [{name: "FILE", level: INFO, settings: {base_dir: "/var/log/jobs"}, sweeper: {duration: 14, settings: {work_dir: "/var/log/jobs"}}}]
metric: {enabled: true, path: /metrics, port: 8102}
loggers: [{name: "STD_OUTPUT", level: INFO}]
reaper: {max_update_hours: 24, max_dangling_hours: 168}
Y
printf 'appname = Harbor\nrunmode = prod\nenablegzip = true\n\n[prod]\nhttpport = 8080\n' > app.conf
printf '%s' "$HT" > passwd; printf '%s' "$KEY" > key
kubectl create cm smoke-harbor -n argo-builds --from-file=registry.yml --from-file=ctl.yml --from-file=js.yml --from-file=app.conf --from-file=passwd --from-file=key --from-file=key.pem
jq -n --slurpfile I "$1" --arg cs $CS --arg js $JS --arg adm $ADM --arg rp $RP --arg rd $RD '
def e(o): o|to_entries|map({name:.key,value:.value});
def c(n;i;cmd;env;m;vm): {name:n,image:i,command:cmd,env:e(env),securityContext:{allowPrivilegeEscalation:false,capabilities:{drop:["ALL"]}},resources:{requests:{cpu:"10m",memory:"32Mi"},limits:{memory:m,cpu:"1"}},volumeMounts:([{name:"tmp",mountPath:"/tmp"}]+vm)};
def f(p;k): {name:"cfg",mountPath:p,subPath:k};
$I[0] as $i | {CORE_SECRET:$cs,JOBSERVICE_SECRET:$js,REGISTRY_CREDENTIAL_USERNAME:"harbor_registry_user",REGISTRY_CREDENTIAL_PASSWORD:$rp,CORE_URL:"http://localhost:8080",REGISTRY_URL:"http://localhost:5000",REGISTRY_CONTROLLER_URL:"http://localhost:8082",TOKEN_SERVICE_URL:"http://localhost:8080/service/token",LOG_LEVEL:"info",METRIC_NAMESPACE:"harbor"} as $b |
{apiVersion:"v1",kind:"Pod",metadata:{name:"smoke-harbor",namespace:"argo-builds"},spec:{restartPolicy:"Always",automountServiceAccountToken:false,terminationGracePeriodSeconds:2,activeDeadlineSeconds:5400,
affinity:{nodeAffinity:{requiredDuringSchedulingIgnoredDuringExecution:{nodeSelectorTerms:[{matchExpressions:[{key:"node-role.kubernetes.io/control-plane",operator:"DoesNotExist"}]}]},preferredDuringSchedulingIgnoredDuringExecution:[{weight:100,preference:{matchExpressions:[{key:"kubernetes.io/hostname",operator:"In",values:["talos4"]}]}}]}},
securityContext:{runAsUser:10000,runAsGroup:10000,fsGroup:10000,runAsNonRoot:true,seccompProfile:{type:"RuntimeDefault"}},
containers:[
(c("pg";$i.pg;["bash","-c","set -e; export PATH=$PATH:$(ls -d /usr/lib/postgresql/*/bin); [ -d /pg/d ] || { initdb -D /pg/d -U postgres --auth=trust >/dev/null; echo \"create database registry\" | postgres --single -D /pg/d postgres >/dev/null; }; exec postgres -D /pg/d -k /tmp -h localhost"];{};"512Mi";[{name:"pg",mountPath:"/pg"}])|.securityContext+={runAsUser:26,runAsGroup:26}),
(c("redis";$i.redis;["redis-server","--save","","--dir","/tmp","--bind","127.0.0.1"];{};"128Mi";[])|.securityContext+={runAsUser:999}),
c("core";$i.core;["/harbor/harbor_core"];$b+{CONFIG_PATH:"/etc/core/app.conf",CORE_LOCAL_URL:"http://127.0.0.1:8080",DATABASE_TYPE:"postgresql",EXT_ENDPOINT:"http://localhost:8080",JOBSERVICE_URL:"http://localhost:8081",METRIC_ENABLE:"true",METRIC_PATH:"/metrics",METRIC_PORT:"8101",METRIC_SUBSYSTEM:"core",PERMITTED_REGISTRY_TYPES_FOR_PROXY_CACHE:"docker-hub,harbor",PORT:"8080",PORTAL_URL:"http://localhost",POSTGRESQL_DATABASE:"registry",POSTGRESQL_HOST:"localhost",POSTGRESQL_PORT:"5432",POSTGRESQL_USERNAME:"postgres",POSTGRESQL_PASSWORD:"x",POSTGRESQL_SSLMODE:"disable",POSTGRESQL_MAX_IDLE_CONNS:"10",POSTGRESQL_MAX_OPEN_CONNS:"50",QUOTA_UPDATE_PROVIDER:"db",REGISTRY_STORAGE_PROVIDER_NAME:"filesystem",REPLICATION_ADAPTER_WHITELIST:"harbor,docker-hub",WITH_TRIVY:"false",_REDIS_URL_CORE:($rd+"/0?idle_timeout_seconds=30"),_REDIS_URL_REG:($rd+"/2?idle_timeout_seconds=30"),HARBOR_ADMIN_PASSWORD:$adm,CSRF_KEY:"0123456789abcdef0123456789abcdef"};"512Mi";[f("/etc/core/app.conf";"app.conf"),f("/etc/core/key";"key"),f("/etc/core/private_key.pem";"key.pem"),{name:"tok",mountPath:"/etc/core/token"}]),
c("jobservice";$i.js;["/harbor/harbor_jobservice","-c","/etc/jobservice/config.yml"];$b+{METRIC_SUBSYSTEM:"jobservice",GC_TIME_WINDOW_HOURS:"0",JOBSERVICE_WEBHOOK_JOB_MAX_RETRY:"3",JOBSERVICE_WEBHOOK_JOB_HTTP_CLIENT_TIMEOUT:"3",REGISTRY_HTTP_CLIENT_TIMEOUT:"30"};"384Mi";[f("/etc/jobservice/config.yml";"js.yml"),{name:"jl",mountPath:"/var/log/jobs"}]),
c("registry";$i.rg;["/usr/bin/registry_DO_NOT_USE_GC","serve","/etc/registry/config.yml"];{REGISTRY_HTTP_SECRET:$cs};"384Mi";[f("/etc/registry/config.yml";"registry.yml"),{name:"cfg",mountPath:"/cfg"},{name:"st",mountPath:"/storage"}]),
c("registryctl";$i.rc;["/home/harbor/harbor_registryctl","-c","/etc/registryctl/config.yml"];{REGISTRY_HTTP_SECRET:$cs,CORE_SECRET:$cs,JOBSERVICE_SECRET:$js};"256Mi";[f("/etc/registry/config.yml";"registry.yml"),f("/etc/registryctl/config.yml";"ctl.yml"),{name:"cfg",mountPath:"/cfg"},{name:"st",mountPath:"/storage"}]),
c("exporter";$i.ex;["/harbor/harbor_exporter"];{HARBOR_DATABASE_DBNAME:"registry",HARBOR_DATABASE_HOST:"localhost",HARBOR_DATABASE_PORT:"5432",HARBOR_DATABASE_SSLMODE:"disable",HARBOR_DATABASE_USERNAME:"postgres",HARBOR_DATABASE_PASSWORD:"x",HARBOR_DATABASE_MAX_IDLE_CONNS:"5",HARBOR_DATABASE_MAX_OPEN_CONNS:"20",HARBOR_EXPORTER_CACHE_CLEAN_INTERVAL:"14400",HARBOR_EXPORTER_CACHE_TIME:"1",HARBOR_EXPORTER_METRICS_ENABLED:"true",HARBOR_EXPORTER_METRICS_PATH:"/metrics",HARBOR_EXPORTER_PORT:"8103",HARBOR_METRIC_NAMESPACE:"harbor",HARBOR_METRIC_SUBSYSTEM:"exporter",HARBOR_REDIS_NAMESPACE:"harbor_job_service_namespace",HARBOR_REDIS_TIMEOUT:"3600",HARBOR_REDIS_URL:($rd+"/1"),HARBOR_SERVICE_HOST:"localhost",HARBOR_SERVICE_PORT:"8080",HARBOR_SERVICE_SCHEME:"http",HARBOR_ADMIN_PASSWORD:$adm,LOG_LEVEL:"info"};"256Mi";[])],
volumes:([{name:"cfg",configMap:{name:"smoke-harbor"}}]+(["tmp","tok","jl","st","pg"]|map({name:.,emptyDir:{}})))}}' | kubectl apply -f -
