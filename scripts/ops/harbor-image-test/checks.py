# Internal: what run.sh asks a throwaway Harbor. Prints one line per answer; the
# answers of two sets of images are compared, so nothing here may vary by run.
import json,urllib.request,urllib.error,base64,time,subprocess,sys,hashlib,os,re
S=open("sec").read().split(); ADM="Aa1"+S[2]; B="http://localhost:8080"; RG="http://localhost:15000"
A="Basic "+base64.b64encode(("admin:"+ADM).encode()).decode(); RA="Basic "+base64.b64encode(("harbor_registry_user:"+S[3]).encode()).decode()
def rq(m,u,d=None,h=None,auth=A):
    h=dict(h or {}); 
    if auth: h["Authorization"]=auth
    if isinstance(d,(dict,list)): d=json.dumps(d).encode(); h.setdefault("Content-Type","application/json")
    try:
        with urllib.request.urlopen(urllib.request.Request(u,data=d,method=m,headers=h),timeout=30) as r: return r.status,r.read(),r.headers
    except urllib.error.HTTPError as e: return e.code,e.read(),e.headers
def P(k,*v): print(k,*v,flush=True)
api=lambda m,p,d=None,**k: rq(m,B+"/api/v2.0"+p,d,**k)
def sh(*c): r=subprocess.run(c,capture_output=True,text=True); return r.returncode,(r.stdout+r.stderr).strip()
s,b,_=api("GET","/health"); P("health",s,sorted((c["name"],c["status"]) for c in json.loads(b)["components"]))
for p in("t","dst"): P("project",api("POST","/projects",{"project_name":p,"metadata":{"public":"false"}})[0])
P("badlogin",api("GET","/users/current",auth="Basic "+base64.b64encode(b"admin:no").decode())[0],api("GET","/users/current")[0])
os.environ["DOCKER_CONFIG"]=os.getcwd()+"/dc"; P("login",sh("crane","auth","login","localhost:8080","-u","admin","-p",ADM,"--insecure")[0])
src="registry.jupitertech.net/dockerhub/library/busybox:1.37.0-musl"
if not os.path.exists("extra.tar"):
    import tarfile; open("extra.txt","w").write("unique\n"); f=tarfile.open("extra.tar","w"); f.add("extra.txt"); f.close()
if not os.path.exists("bb.tar"):
    e=dict(os.environ); e.pop("DOCKER_CONFIG"); subprocess.run(["crane","pull","--platform","linux/amd64",src,"bb.tar"],env=e,check=True)
for t in("1","2"): P("push",t,sh("crane","push","bb.tar","localhost:8080/t/bb:"+t,"--insecure")[0])
P("digest",sh("crane","digest","localhost:8080/t/bb:1","--insecure"))
P("tags",sh("crane","ls","localhost:8080/t/bb","--insecure"))
m=json.loads(sh("crane","manifest","localhost:8080/t/bb:1","--insecure")[1]); L=m["layers"][0]["digest"]
r=subprocess.run(["crane","blob","localhost:8080/t/bb@"+L,"--insecure"],capture_output=True); P("blob matches","sha256:"+hashlib.sha256(r.stdout).hexdigest()==L,len(r.stdout))
P("mutate/append",sh("crane","mutate","localhost:8080/t/bb:1","-t","localhost:8080/t/bb:3","--label","a=b","--insecure")[0])
# registry directly
P("reg ping",rq("GET",RG+"/v2/",auth=RA)[0],rq("GET",RG+"/v2/",auth=None)[0]); P("reg catalog",rq("GET",RG+"/v2/_catalog",auth=RA)[1])
s,b,h=rq("GET",RG+"/v2/t/bb/blobs/"+L,h={"Range":"bytes=10-19"},auth=RA); P("range",s,len(b),h.get("Content-Range"))
d=os.urandom(0)+b"x"*3000000+b"end"; dg="sha256:"+hashlib.sha256(d).hexdigest()
s,b,h=rq("POST",RG+"/v2/t/bb/blobs/uploads/",b"",auth=RA); u=h["Location"]; P("upload start",s)
for a,z in((0,2000000),(2000000,len(d))):
    s,b,h=rq("PATCH",u,d[a:z],{"Content-Type":"application/octet-stream","Content-Range":f"{a}-{z-1}"},auth=RA); u=h["Location"]; P("chunk",s,h.get("Range"))
s,b,h=rq("PUT",u+("&" if "?" in u else "?")+"digest="+dg,b"",auth=RA); P("upload done",s,h.get("Docker-Content-Digest")==dg)
s,b,h=rq("POST",RG+"/v2/t/bb/blobs/uploads/",b"",auth=RA); P("bad digest",rq("PUT",h["Location"]+("&" if "?" in h["Location"] else "?")+"digest="+dg,b"bad",auth=RA)[0])
P("missing",rq("GET",RG+"/v2/t/bb/manifests/nope",auth=RA)[:2])
def wait(g,n=40):
    for _ in range(n):
        s=g()
        if s and s.lower() not in("pending","running","scheduled","inprogress","in_progress"): return s
        time.sleep(1.5)
    return "TIMEOUT "+str(s)
# replication t -> dst through jobservice
s,_,_=api("POST","/registries",{"name":"self","type":"harbor","url":"http://127.0.0.1:8080","insecure":True,"credential":{"type":"basic","access_key":"admin","access_secret":ADM}}); P("registry ep",s)
rid=json.loads(api("GET","/registries")[1])[0]["id"]
P("policy",api("POST","/replication/policies",{"name":"r","dest_registry":{"id":rid},"dest_namespace":"dst","dest_namespace_replace_count":1,"trigger":{"type":"manual"},"enabled":True,"override":True,"filters":[{"type":"name","value":"t/**"}]})[0])
pid=json.loads(api("GET","/replication/policies")[1])[0]["id"]; P("replicate",api("POST","/replication/executions",{"policy_id":pid})[0])
P("replication",wait(lambda:json.loads(api("GET","/replication/executions")[1])[0]["status"])); ex=json.loads(api("GET","/replication/executions")[1])[0]; P("  ",ex["succeed"],ex["failed"],ex["total"])
P("replicated digest",sh("crane","digest","localhost:8080/dst/bb:3","--insecure")[1]==sh("crane","digest","localhost:8080/t/bb:3","--insecure")[1])
tk=json.loads(api("GET",f"/replication/executions/{ex['id']}/tasks")[1])[0]["id"]; P("job log",len(api("GET",f"/replication/executions/{ex['id']}/tasks/{tk}/log",h={"Accept":"text/plain"})[1])>100)
# delete + GC (jobservice -> registryctl -> storage)
P("delete",api("DELETE","/projects/t/repositories/bb/artifacts/3")[0])
q=lambda x: subprocess.run(["kubectl","exec","-n","argo-builds","smoke-harbor","-c","pg","--","psql","-h","localhost","-U","postgres","registry","-Atc",x],capture_output=True,text=True).stdout.strip()
P("delete bb:2 blobs kept, push+delete unique image",sh("crane","append","-b","localhost:8080/t/bb:1","-f","extra.tar","-t","localhost:8080/t/uniq:1","--insecure")[0]); U=json.loads(sh("crane","manifest","localhost:8080/t/uniq:1","--insecure")[1])["layers"][-1]["digest"]
P("uniq in storage",rq("HEAD",RG+"/v2/t/uniq/blobs/"+U,auth=RA)[0],api("DELETE","/projects/t/repositories/uniq")[0]); q("update blob set update_time=now()-interval '5 hours'"); q("update artifact_trash set creation_time=now()-interval '5 hours'")
P("gc start",api("POST","/system/gc/schedule",{"parameters":{"delete_untagged":True,"dry_run":False,"workers":1},"schedule":{"type":"Manual"}})[0])
P("gc",wait(lambda:json.loads(api("GET","/system/gc")[1])[0]["job_status"])); g=json.loads(api("GET","/system/gc")[1])[0]
lg=api("GET",f"/system/gc/{g['id']}/log",h={"Accept":"text/plain"})[1].decode(); P("gc params",{k:v for k,v in json.loads(g["job_parameters"]).items() if k!="time_window"}); P("gc errors",len(re.findall(r"\[ERROR\]",lg)))
P("uniq after gc",rq("HEAD",RG+"/v2/t/uniq/blobs/"+U,auth=RA)[0]); P("audit purge",api("POST","/system/purgeaudit/schedule",{"parameters":{"audit_retention_hour":24,"dry_run":True,"include_event_types":"create_artifact,delete_artifact,pull_artifact"},"schedule":{"type":"Manual"}})[0]); P("purge",wait(lambda:json.loads(api("GET","/system/purgeaudit")[1])[0]["job_status"]))
P("still pulls",sh("crane","digest","localhost:8080/t/bb:2","--insecure"))
js="Harbor-Secret "+S[1]; P("js stats",rq("GET","http://localhost:18081/api/v1/stats",auth="Harbor-Secret "+S[0])[0],rq("GET","http://localhost:18081/api/v1/stats",auth="Harbor-Secret no")[0])
P("ctl health",rq("GET","http://localhost:18082/api/health",auth="Harbor-Secret "+S[1])[0]); P("ctl noauth",rq("DELETE","http://localhost:18082/api/registry/blob/"+dg,auth=None)[0])
time.sleep(2)
for n,p in(("exporter",18103),("jobservice",18102),("registry",18104)):
    s,b,_=rq("GET",f"http://localhost:{p}/metrics",auth=None); t=b.decode(); P("metrics",n,s,sorted({x.split()[2] for x in t.split("\n") if x.startswith("# TYPE") and not re.search(r" (go_|process_|promhttp)",x)}))
    if n=="exporter": P("  ",[x for x in t.split("\n") if re.match(r"harbor_(up|health|project_total|system_info|project_repo_total|artifact)",x)])
