// cron-parser 5 renamed the one call BullMQ makes (parseExpression).
'use strict';
const { CronExpressionParser } = require('./dist/index.js');
exports.CronExpressionParser = CronExpressionParser;
exports.parseExpression = (pattern, options) => CronExpressionParser.parse(pattern, options);
