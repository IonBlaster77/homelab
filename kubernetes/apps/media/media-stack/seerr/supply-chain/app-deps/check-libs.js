// Prints what Seerr's job timer and file finder make of fixed input. Run before
// and after the library swap; the output must be identical.
const { createRequire } = require('module');
const P = '/app/node_modules/';
const sched = createRequire(require('fs').realpathSync(P + 'node-schedule') + '/lib/Job.js');
const cron = sched('cron-parser'), CronDate = sched('cron-parser/lib/date');
const start = new Date('2026-12-30T04:15:27Z');
for (const tz of [undefined, 'UTC', 'Australia/Adelaide', 'America/New_York'])
  for (const spec of ['0 0 3 * * *', '0 */5 * * * *', '0 0 */12 * * *', '0 30 1 * * 0', '0 0 0 1 */3 *', '*/15 * * * *', '0 0 4 * * 1-5', '30 2 29 2 *', '0 0 1 * 7', '0 30 2 * * 6#1']) {
    let r;
    try { const it = cron.parseExpression(spec, { currentDate: start, tz }); r = Array.from({ length: 25 }, () => { const d = it.next(); if (!(d instanceof CronDate)) throw new Error('class'); return d.toDate().toISOString(); }); } catch (e) { r = ['refused']; }
    console.log(tz, spec, r.join(' '));
  }
for (const bad of ['61 * * * *', 'hello', '* * * * * * *']) { let r = 'accepted'; try { cron.parseExpression(bad, {}); } catch { r = 'refused'; } console.log(bad, r); }
const schedule = require(P + 'node-schedule');
for (const spec of ['0 0 3 * * *', { hour: 5, minute: 30 }, { dayOfWeek: 1, hour: 0, minute: 0, tz: 'Australia/Adelaide' }]) {
  const j = schedule.scheduleJob({ start: new Date('2031-04-05T00:00:00Z'), rule: spec }, () => {});
  console.log(JSON.stringify(spec), j.nextInvocation().toDate().toISOString()); j.cancel();
}
const rule = new schedule.RecurrenceRule(); rule.minute = [0, 20, 40]; rule.second = 5;
console.log('rule', new Date(rule.nextInvocationDate(start).getTime()).toISOString());
const { importClassesFromDirectories } = require(P + 'typeorm/util/DirectoryExportedClassesLoader');
(async () => {
  // A job must keep running: three times, two seconds apart, with a next run planned.
  const n = await new Promise((done) => { let i = 0; const t = setTimeout(() => done(i), 12000); const j = schedule.scheduleJob('*/2 * * * * *', () => { if (++i === 3) { clearTimeout(t); done(j.nextInvocation() ? 'ok' : 'no next run'); j.cancel(); } }); });
  console.log('repeats', n);
  if (n !== 'ok') { console.error('jobs do not repeat', n); process.exit(1); }
  for (const dir of ['/app/dist/entity/**/*.js', '/app/dist/migration/postgres/**/*.js', '/app/dist/subscriber/**/*.js', '/app/dist/none/*.js'])
    console.log(dir, (await importClassesFromDirectories({ log() {} }, [dir])).map((c) => c.name).join(' '));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
