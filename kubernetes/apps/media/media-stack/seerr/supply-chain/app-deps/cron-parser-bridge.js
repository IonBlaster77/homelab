// cron-parser 5 renamed the one call node-schedule 2 makes (parseExpression).
'use strict';
const { CronExpressionParser } = require('/app/node_modules/.pnpm/html-libs-patched/node_modules/cron-parser');
exports.parseExpression = (spec, options) => CronExpressionParser.parse(spec, options);
