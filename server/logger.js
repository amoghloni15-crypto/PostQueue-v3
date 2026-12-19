// server/logger.js — PostQueue v2
// Updated: addLog now accepts profileId as 5th argument (propagated from index.js/scheduler.js).

'use strict';

const { createLogger, format, transports } = require('winston');
const path = require('path');
const fs   = require('fs');

const LOG_DIR = process.env.DATA_DIR
  ? path.join(process.env.DATA_DIR, 'logs')
  : path.join(__dirname, '../data/logs');

fs.mkdirSync(LOG_DIR, { recursive: true });

const logger = createLogger({
  level: 'info',
  format: format.combine(
    format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    format.errors({ stack: true }),
    format.json()
  ),
  transports: [
    new transports.Console({
      format: format.combine(
        format.colorize(),
        format.printf(({ timestamp, level, message }) =>
          `[${timestamp}] ${level}: ${message}`
        )
      ),
    }),
    new transports.File({
      filename: path.join(LOG_DIR, 'postqueue.log'),
      maxsize:  5 * 1024 * 1024,
      maxFiles: 7,
      tailable: true,
    }),
    new transports.File({
      filename: path.join(LOG_DIR, 'errors.log'),
      level:    'error',
      maxsize:  2 * 1024 * 1024,
      maxFiles: 3,
    }),
  ],
});

let _db = null;
function setDB(db) { _db = db; }

// profileId is the new optional 4th argument (itemId is 2nd, meta 3rd)
function log(level, message, itemId = null, meta = null, profileId = null) {
  logger[level](message, meta ? { itemId, ...meta } : { itemId });
  if (_db) _db.addLog(level, message, itemId, meta, profileId);
}

module.exports = {
  setDB,
  info:  (msg, itemId, meta, profileId) => log('info',  msg, itemId, meta, profileId),
  warn:  (msg, itemId, meta, profileId) => log('warn',  msg, itemId, meta, profileId),
  error: (msg, itemId, meta, profileId) => log('error', msg, itemId, meta, profileId),
  raw:   logger,
};
