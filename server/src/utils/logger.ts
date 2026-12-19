import fs from 'fs';
import path from 'path';
import { createLogger, format, transports } from 'winston';
import { config } from '../config/env';
import { redactSecrets } from './crypto';

fs.mkdirSync(config.logDir, { recursive: true });

export interface LogSink {
  addActivityLog: (
    level: string,
    message: string,
    itemId?: string | null,
    meta?: Record<string, unknown> | null,
    accountId?: number | null
  ) => void;
}

let sink: LogSink | null = null;

export function setLogSink(nextSink: LogSink | null): void {
  sink = nextSink;
}

const redactFormat = format((info) => {
  if (typeof info.message === 'string') {
    info.message = redactSecrets(info.message);
  }
  return info;
});

const winstonLogger = createLogger({
  level: config.isTest ? 'warn' : 'info',
  format: format.combine(
    redactFormat(),
    format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    format.errors({ stack: true }),
    format.json()
  ),
  transports: [
    new transports.Console({
      silent: config.isTest,
      format: format.combine(
        format.colorize(),
        format.printf(({ timestamp, level, message }) => `[${timestamp}] ${level}: ${message}`)
      ),
    }),
    new transports.File({
      filename: path.join(config.logDir, 'postqueue.log'),
      maxsize: 5 * 1024 * 1024,
      maxFiles: 7,
      tailable: true,
    }),
    new transports.File({
      filename: path.join(config.logDir, 'errors.log'),
      level: 'error',
      maxsize: 2 * 1024 * 1024,
      maxFiles: 3,
    }),
  ],
});

function writeLog(
  level: 'info' | 'warn' | 'error',
  message: string,
  itemId: string | null = null,
  meta: Record<string, unknown> | null = null,
  accountId: number | null = null
): void {
  const safeMsg = redactSecrets(message);
  const safeMeta = meta
    ? (JSON.parse(redactSecrets(JSON.stringify(meta))) as Record<string, unknown>)
    : null;
  winstonLogger[level](safeMsg, safeMeta ? { itemId, accountId, ...safeMeta } : { itemId, accountId });
  if (sink) {
    try {
      sink.addActivityLog(level, safeMsg, itemId, safeMeta, accountId);
    } catch {
      // Avoid recursive log errors
    }
  }
}

export const logger = {
  info: (msg: string, itemId?: string | null, meta?: Record<string, unknown> | null, accountId?: number | null) =>
    writeLog('info', msg, itemId ?? null, meta ?? null, accountId ?? null),
  warn: (msg: string, itemId?: string | null, meta?: Record<string, unknown> | null, accountId?: number | null) =>
    writeLog('warn', msg, itemId ?? null, meta ?? null, accountId ?? null),
  error: (msg: string, itemId?: string | null, meta?: Record<string, unknown> | null, accountId?: number | null) =>
    writeLog('error', msg, itemId ?? null, meta ?? null, accountId ?? null),
};
