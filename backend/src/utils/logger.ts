import fs from 'fs';
import path from 'path';
import winston from 'winston';

const logDirectory = path.resolve(process.env.LOG_DIR || './logs');
const timestamp = winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' });
const errors = winston.format.errors({ stack: true });
const splat = winston.format.splat();

export function redactLogValue(value: unknown, key = '', seen = new WeakSet<object>()): unknown {
  if (/(?:authorization|cookie|password|api[_-]?key|token|secret|prompt|query|summary|attachment|imageData|sourceImage|preview|^text$|^content$)/i.test(key)) return '[redacted]';
  if (typeof value === 'string') return value
    .replace(/Bearer\s+[^\s,;"']+/gi, 'Bearer [redacted]')
    .replace(/data:[^\s"']+;base64,[A-Za-z0-9+/=]+/gi, '[attachment]')
    .replace(/\b(?:sk|key)-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/((?:api[_-]?key|access[_-]?token|token|secret|password)\s*[:=]\s*)[^\s,;&"']+/gi, '$1[redacted]')
    .replace(/https?:\/\/[^\s"'<>]+/gi, raw => { try { const url = new URL(raw); return `${url.origin}${url.pathname}${url.search ? '?[redacted]' : ''}${url.hash ? '#[redacted]' : ''}`; } catch { return '[url]'; } });
  if (value instanceof Error) return { name: value.name, message: redactLogValue(value.message), ...(value.stack ? { stack: redactLogValue(value.stack) } : {}) };
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map(item => redactLogValue(item, key, seen));
  return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, redactLogValue(item, field, seen)]));
}
const redact = winston.format(info => {
  for (const key of Object.keys(info)) info[key] = redactLogValue(info[key], key);
  return info;
});
const consoleFormat = winston.format.combine(timestamp, errors, splat, redact(), winston.format.json());

const transports: winston.transport[] = [
  new winston.transports.Console({ format: consoleFormat }),
];

if (process.env.LOG_TO_FILES !== 'false') {
  fs.mkdirSync(logDirectory, { recursive: true });
  const fileOptions = {
    maxsize: 10 * 1024 * 1024,
    maxFiles: 5,
    tailable: true,
    format: winston.format.combine(timestamp, errors, splat, redact(), winston.format.json()),
  };
  transports.push(
    new winston.transports.File({ ...fileOptions, filename: path.join(logDirectory, 'error.log'), level: 'error' }),
    new winston.transports.File({ ...fileOptions, filename: path.join(logDirectory, 'combined.log') }),
  );
}

export const logger = winston.createLogger({
  level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
  transports,
});
