import fs from 'fs';
import path from 'path';
import winston from 'winston';

const logDirectory = path.resolve(process.env.LOG_DIR || './logs');
const timestamp = winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' });
const errors = winston.format.errors({ stack: true });
const splat = winston.format.splat();

const consoleFormat = winston.format.combine(
  timestamp,
  errors,
  splat,
  winston.format.colorize(),
  winston.format.printf(({ level, message, timestamp: time, stack }) => (
    stack ? `${time} [${level}]: ${message}\n${stack}` : `${time} [${level}]: ${message}`
  )),
);

const transports: winston.transport[] = [
  new winston.transports.Console({ format: consoleFormat }),
];

if (process.env.LOG_TO_FILES !== 'false') {
  fs.mkdirSync(logDirectory, { recursive: true });
  const fileOptions = {
    maxsize: 10 * 1024 * 1024,
    maxFiles: 5,
    tailable: true,
    format: winston.format.combine(timestamp, errors, splat, winston.format.json()),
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
