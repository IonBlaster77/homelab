// Print what domutils (through htmlparser2) and html-to-text give for small pages.
const fs = require("fs"), path = require("path"), assert = require("assert");
const pnpm = "/app/worker/node_modules/.pnpm";
const dir = (p) => path.join(pnpm, fs.readdirSync(pnpm).find((d) => d.startsWith(p + "@")), "node_modules", p);
const hp = require(dir("htmlparser2")), { convert } = require(dir("html-to-text")), D = hp.DomUtils;
assert.equal(JSON.parse(fs.readFileSync(dir("domutils") + "/package.json")).version, process.argv[2]);
const html = `<html><head><title>T &amp; t</title></head><body><h1 id="a" class="x">Hi <b>there</b></h1><!-- c -->
<p>One<br>two &euro; <a href="https://example.com/?a=1&b=2">link</a></p><ul><li>1</li><li>2</li></ul>
<table><tr><td>c1</td><td>c2</td></tr></table><script>1<2</script></body></html>`;
const doc = hp.parseDocument(html);
const h1 = D.getElementById("a", doc.children), lis = D.getElementsByTagName("li", doc.children);
const names = (l) => l.map((n) => n.name || n.type);
const feed = `<rss version="2.0"><channel><title>F</title><link>https://example.com</link><item><guid>1</guid><title>I</title><link>https://example.com/1</link><pubDate>Mon, 28 Dec 2026 00:00:00 GMT</pubDate><media:content url="https://example.com/i.png" medium="image"/></item></channel></rss>`;
console.log(JSON.stringify({
  outer: D.getOuterHTML(h1), inner: D.getInnerHTML(h1), text: D.textContent(h1), innerText: D.innerText(doc.children), getText: D.getText(h1),
  attr: D.getAttributeValue(h1, "class"), has: D.hasAttrib(h1, "id"), li: names(lis), parent: D.getParent(h1).name, next: D.getSiblings(lis[0]).length,
  all: names(D.findAll((e) => e.name.length === 1, doc.children)), one: D.findOne((e) => e.name === "a", doc.children).attribs,
  subsets: names(D.removeSubsets([h1, ...h1.children, ...lis])), order: names(D.uniqueSort([lis[1], h1, lis[0], h1])), pos: D.compareDocumentPosition(lis[0], lis[1]),
  filter: names(D.filter((n) => n.type === "text" || n.type === "tag", h1)), feed: hp.parseFeed(feed),
}, null, 1));
D.removeElement(lis[0]); D.appendChild(h1, lis[0]); D.prepend(lis[1], hp.parseDocument("<li>0</li>").children[0]);
// The versions write the same character as &#x20ac; or &#8364;: compare as decimal.
console.log(D.getOuterHTML(doc).replace(/&#x([0-9a-f]+);/gi, (_, h) => `&#${parseInt(h, 16)};`));
console.log(convert(html, { wordwrap: 60, selectors: [{ selector: "table", format: "dataTable" }] }));
