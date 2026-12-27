// domutils 4 no longer passes on these helpers, which cheerio 1.0, css-select 5
// and htmlparser2 8-10 still call through it. Everything else is domutils 4.
'use strict';
const d = require('/app/node_modules/.pnpm/html-libs-patched/node_modules/domutils');
const h = require('/app/node_modules/.pnpm/node_modules/domhandler');
for (const k of Object.keys(d)) exports[k] = d[k];
for (const k of ['isTag', 'isCDATA', 'isText', 'isComment', 'isDocument', 'hasChildren']) {
  if (typeof h[k] !== 'function') throw new Error(`domhandler has no ${k}`);
  exports[k] = h[k];
}
exports.findOneChild = (test, nodes) => nodes.find(test);
