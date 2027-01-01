// glob 15 returns files in the opposite order to glob 10. Seerr's database library
// loads its entities, migrations and subscribers in the order glob returns them,
// so keep the old order. check-libs.js must give the same output as before.
const glob = require('../../node_modules/glob');
const globSync = (...args) => glob.globSync(...args).reverse();
const globAsync = async (...args) => (await glob.glob(...args)).reverse();
module.exports = Object.assign(globAsync, glob, { glob: globAsync, globSync, sync: globSync });
