// cron-parser 5 renamed the one call node-schedule 2 makes (parseExpression), and
// made _endDate private. node-schedule plans a job's next run only while
// _endDate is null, so without it every job runs once and never again.
'use strict';
const { CronExpressionParser } = require('/app/node_modules/.pnpm/html-libs-patched/node_modules/cron-parser');
exports.parseExpression = (spec, options) => Object.assign(CronExpressionParser.parse(spec, options), { _endDate: (options && options.endDate) || null });
