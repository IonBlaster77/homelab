// Prints what the swapped libraries do, to compare the old and new versions.
// "server": starts the app and prints how it answers a live-card request.
const fs = require("fs"), path = require("path"), assert = require("assert"), { once } = require("events");
const pnpm = "/app/node_modules/.pnpm";
const load = (p) => require(path.join(pnpm, fs.readdirSync(pnpm).find((d) => d.startsWith(p.replace("/", "+") + "@")), "node_modules", p));
async function ws() {
  const { WebSocket, WebSocketServer } = load("ws"), out = [];
  for (const perMessageDeflate of [false, true]) {
    const s = new WebSocketServer({ port: 0, host: "127.0.0.1", perMessageDeflate }); await once(s, "listening");
    s.on("connection", (c) => c.on("message", (m, bin) => c.send(m, { binary: bin })));
    const c = new WebSocket(`ws://127.0.0.1:${s.address().port}`, { perMessageDeflate }); await once(c, "open");
    for (const m of ["hi", "x".repeat(70000), Buffer.alloc(200000, 7)]) { c.send(m); const [r, bin] = await once(c, "message"); assert(Buffer.from(m).equals(r)); out.push([r.length, bin]); }
    c.close(1000, "bye"); const [code, why] = await once(c, "close"); out.push([code, String(why), c.extensions]); s.close();
  }
  console.log("ws", JSON.stringify(out));
}
async function grpc() {
  const g = load("@grpc/grpc-js"), id = (b) => b, def = { Echo: { path: "/t.T/Echo", requestStream: false, responseStream: false, requestSerialize: id, requestDeserialize: id, responseSerialize: id, responseDeserialize: id } };
  const s = new g.Server(); s.addService(def, { Echo: (c, cb) => String(c.request) === "no" ? cb({ code: g.status.NOT_FOUND, details: "nope" }) : cb(null, c.request) });
  const port = await new Promise((ok, no) => s.bindAsync("127.0.0.1:0", g.ServerCredentials.createInsecure(), (e, p) => e ? no(e) : ok(p)));
  const c = new (g.makeGenericClientConstructor(def, "T"))(`127.0.0.1:${port}`, g.credentials.createInsecure());
  const call = (m) => new Promise((ok) => c.Echo(Buffer.from(m), (e, r) => ok(e ? [e.code, e.details] : String(r))));
  console.log("grpc", JSON.stringify([await call("hi"), await call("no")])); c.close(); s.forceShutdown();
}
async function xml() {
  // The app imports the ES modules; require() gets a bundled file instead, which hides a missing library.
  const dir = path.join(pnpm, fs.readdirSync(pnpm).find((d) => d.startsWith("fast-xml-parser@")), "node_modules/fast-xml-parser");
  const esm = await import(path.join(dir, JSON.parse(fs.readFileSync(path.join(dir, "package.json"))).module));
  const t = `<?xml version="1.0"?><root a="1" b="x &amp; y"><s:n xmlns:s="urn:x">12</s:n><l>1</l><l>2.50</l><l>007</l><e/><c><![CDATA[<raw>]]></c><t> hi &lt;b&gt; &#65; </t><!-- no --></root>`;
  for (const { XMLParser } of [load("fast-xml-parser"), esm]) for (const o of [{ ignoreAttributes: false }, {}, { ignoreAttributes: false, parseAttributeValue: true, removeNSPrefix: true }]) console.log("xml", JSON.stringify(new XMLParser(o).parse(t)));
}
function semver() {
  const s = load("semver");
  console.log("semver", s.satisfies("1.2.3", "^1.0.0 || >=3"), s.gt("2.0.0-rc.1", "2.0.0"), s.coerce("v3.4").version, s.validRange("~1.2 <1.2.9"), ["1.10.0", "1.9.0", "1.9.0-a"].sort(s.compare).join());
}
async function server() {
  const log = [], p = require("child_process").spawn("node", ["server.js"], { cwd: "/app", env: { ...process.env, PORT: "3999", HOSTNAME: "127.0.0.1", HOMEPAGE_ALLOWED_HOSTS: "*" } });
  for (const o of [p.stdout, p.stderr]) o.on("data", (d) => log.push(String(d)));
  const get = async (u) => { const r = await fetch("http://127.0.0.1:3999" + u, { signal: AbortSignal.timeout(20000) }); return [r.status, await r.text()]; };
  for (let i = 0; ; i++) { try { assert.equal((await get("/api/healthcheck"))[0], 200); break; } catch (e) { if (i > 30) throw new Error(log.join("")); await new Promise((ok) => setTimeout(ok, 1000)); } }
  const card = await get("/api/services/proxy?group=none&service=none&index=0"); p.kill();
  assert(!/Cannot find (package|module)/.test(log.join("")), log.join("")); console.log("card", JSON.stringify(card));
}
(async () => { if (process.argv[2] === "server") { await server(); process.exit(0); } await ws(); await grpc(); await xml(); semver(); process.exit(0); })().catch((e) => { console.error(e); process.exit(1); });
