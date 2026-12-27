// Prints what Seerr's email libraries make of some HTML. Run before and after
// the library swap; the output must be identical.
const fs = require('fs'), path = require('path');
const P = '/app/node_modules/.pnpm/node_modules/';
const juice = require(P + 'juice'), cheerio = require(P + 'cheerio'), { simpleParser } = require(P + 'mailparser');
const h2t = fs.readdirSync('/app/node_modules/.pnpm').filter((d) => d.startsWith('html-to-text@'))
  .map((d) => [d, require(`/app/node_modules/.pnpm/${d}/node_modules/html-to-text`)]);
const pug = require('/app/node_modules/pug');
const page = `<!DOCTYPE html><html><head><style>.a{color:red}td>a:first-child{margin:0 1px}p+p,li:nth-child(2n+1){font-weight:bold}
@media print{.a{color:blue}}</style></head><body><!-- note --><div class="a b" id="x"><p>One &amp; two &eacute; &nbsp;</p><p>Two<br>lines</p>
<table><tr><td><a href="https://e.test/?a=1&amp;b=2">Link</a><td>unclosed<tr><td>next</table><ul><li>1<li>2<li>3</ul>
<svg viewBox="0 0 1 1"><path d="M0"/></svg><img src="cid:1" alt="pic"><template><b>t</b></template><script>if (a < b && c) {}</script></div></body></html>`;
const out = (n, v) => console.log(`### ${n}\n${v}`);
(async () => {
  const docs = [['page', page], ['fragment', '<p>a<b>b<i>c</b>d</i> &lt;x&gt;<td>loose'], ['empty', '']];
  const user = { displayName: 'A <b>', email: 'a@e.test', avatar: '/a.png' };
  const locals = { applicationTitle: 'Seerr', applicationUrl: 'https://e.test', recipientName: 'A & B', recipientEmail: 'a@e.test', body: 'Body <1>',
    mediaName: 'Film: "X"', mediaPlot: 'Plot '.repeat(50), mediaExtra: [{ name: 'Seasons', value: '1, 2' }], imageUrl: 'https://e.test/i.jpg',
    timestamp: 'now', requestedBy: 'C', actionUrl: 'https://e.test/m/1', event: 'Event', password: 'p&w', resetPasswordLink: 'https://e.test/r?x=1&y=2',
    issueDescription: 'broken', issueType: 'Video', cache: false, user };
  const dir = '/app/dist/templates/email';
  let n = 0;
  for (const t of fs.readdirSync(dir).sort()) {
    const f = path.join(dir, t, 'html.pug');
    if (fs.existsSync(f)) { docs.push([t, pug.renderFile(f, locals)]); n++; }
  }
  if (n < 4) throw new Error('email templates not found');
  for (const [n, html] of docs) {
    out(`${n} juice`, juice(html));
    out(`${n} juice kept styles`, juice(html, { removeStyleTags: false, preserveImportant: true, xmlMode: true }));
    for (const [v, m] of h2t) out(`${n} ${v}`, m.convert ? m.convert(html, { wordwrap: 60 }) : m.htmlToText(html));
    for (const xml of [false, true]) {
      const $ = cheerio.load(html, xml ? { xml: true } : undefined);
      $('p').first().after('<hr>').addClass('n').attr('t', '"q"'); $('li:nth-child(2)').remove(); $('a').wrap('<span/>');
      out(`${n} cheerio xml=${xml}`, [$.html(), $.text(), $('td > a, p + p, [class~="a"], :not(p) > b').length, $('div').children().length, $('p').parent().closest('div').index()].join('\n'));
    }
    const m = await simpleParser(`From: a@e.test\r\nTo: b@e.test\r\nSubject: s\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${html}`);
    out(`${n} mailparser`, [m.text, m.html, m.textAsHtml].join('\n'));
  }
})().catch((e) => { console.error(e); process.exit(1); });
