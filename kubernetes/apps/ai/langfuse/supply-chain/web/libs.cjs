// Prints what the swapped libraries do, to compare the old and new versions.
const fs = require("fs"), path = require("path"), assert = require("assert"), { once } = require("events");
const pnpm = "/app/node_modules/.pnpm";
const load = (p) => require(path.join(pnpm, fs.readdirSync(pnpm).find((d) => d.startsWith(p.replace("/", "+") + "@")), "node_modules", p));
async function grpc() {
  const g = load("@grpc/grpc-js"), id = (b) => b, def = { Echo: { path: "/t.T/Echo", requestStream: false, responseStream: false, requestSerialize: id, requestDeserialize: id, responseSerialize: id, responseDeserialize: id } };
  const s = new g.Server(); s.addService(def, { Echo: (c, cb) => String(c.request) === "no" ? cb({ code: g.status.NOT_FOUND, details: "nope" }) : cb(null, c.request) });
  const port = await new Promise((ok, no) => s.bindAsync("127.0.0.1:0", g.ServerCredentials.createInsecure(), (e, p) => e ? no(e) : ok(p)));
  const c = new (g.makeGenericClientConstructor(def, "T"))(`127.0.0.1:${port}`, g.credentials.createInsecure());
  const call = (m) => new Promise((ok) => c.Echo(Buffer.from(m), (e, r) => ok(e ? [e.code, e.details] : String(r))));
  console.log("grpc", JSON.stringify([await call("hi"), await call("no")])); c.close(); s.forceShutdown();
}
function yaml() {
  const y = load("js-yaml");
  const t = "a: &x {b: 1, c: [1, 2.5, true, null, ~]}\nd: *x\ne:\n  <<: *x\n  f: |\n    two\n    lines\ng: 2026-12-31T00:00:00Z\nh: !!binary aGk=\n'q': \"\\u00e9\"\n";
  console.log("yaml", JSON.stringify(y.load(t)), JSON.stringify(y.dump(y.load(t))), JSON.stringify(y.loadAll("---\na: 1\n---\nb: 2\n")));
  for (const bad of ["a: [1", "a: 1\na: 2", "a: *none"]) try { y.load(bad); console.log("accepted", bad); } catch (e) { console.log(e.name, e.reason); }
}
(async () => { await grpc(); yaml(); process.exit(0); })().catch((e) => { console.error(e); process.exit(1); });
