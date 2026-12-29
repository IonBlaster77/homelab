// When BullMQ would run repeating jobs. The output must be the same with both versions.
const fs = require("fs"), path = require("path");
const pnpm = process.argv[2] || "/app/worker/node_modules/.pnpm";
const cron = require(path.join(pnpm, "cron-parser@4.9.0/node_modules/cron-parser"));
const now = Date.parse("2026-12-30T04:15:27Z");
for (const tz of [undefined, "UTC", "Australia/Adelaide", "America/New_York"])
  for (const pattern of ["0 * * * *", "*/5 * * * *", "30 5 * * *", "0 0 * * *", "5 0,8,16 * * *", "0 2 * * 1-5", "15 3 1 */2 *", "*/10 * * * * *", "0 30 2 * * 0", "30 2 29 2 *", "bad", "61 * * * *"]) {
    let r;
    try { const it = cron.parseExpression(pattern, { pattern, tz, currentDate: new Date(now) }); r = Array.from({ length: 20 }, () => it.next().getTime()); } catch { r = "refused"; }
    console.log(tz, pattern, String(r));
  }
for (const o of [{ startDate: new Date(now + 864e5) }, { endDate: new Date(now + 3 * 36e5) }]) {
  // BullMQ starts from the later of now and the start date.
  const it = cron.parseExpression("0 * * * *", { ...o, currentDate: o.startDate || new Date(now) }), r = [];
  try { for (let i = 0; i < 5; i++) r.push(it.next().getTime()); } catch { r.push("end"); }
  console.log(JSON.stringify(o), String(r));
}
