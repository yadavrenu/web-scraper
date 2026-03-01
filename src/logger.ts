import * as fs from 'node:fs';
import * as path from 'node:path';

const LOG_FILE = path.resolve(process.cwd(), 'errors.log');

function formatTimestamp(): string {
  return new Date().toISOString();
}

function formatErrorDetail(error: unknown): string {
  if (error == null) {
    return '';
  }

  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  if (typeof error === 'number' || typeof error === 'boolean' || typeof error === 'bigint') {
    return `${error}`;
  }

  try {
    return JSON.stringify(error);
  } catch {
    return 'Unserializable error value';
  }
}

/**
 * Appends an error message to errors.log with a timestamp.
 */
export function logError(context: string, message: string, error?: unknown): void {
  const errorDetail = error instanceof Error ? error.message : formatErrorDetail(error);
  const line = `[${formatTimestamp()}] [ERROR] [${context}] ${message}${errorDetail ? ` | ${errorDetail}` : ''}\n`;

  fs.appendFileSync(LOG_FILE, line, 'utf8');
  console.error(line.trim());
}

/**
 * Logs an informational message to stdout.
 */
export function logInfo(context: string, message: string): void {
  const line = `[${formatTimestamp()}] [INFO]  [${context}] ${message}`;
  console.log(line);
}

/**
 * Logs a warning message to stdout.
 */
export function logWarn(context: string, message: string): void {
  const line = `[${formatTimestamp()}] [WARN]  [${context}] ${message}`;
  console.warn(line);
}

/**
 * Clears the errors.log file at startup so each run starts fresh.
 */
export function initLogger(): void {
  fs.writeFileSync(LOG_FILE, `--- Scraper run started at ${formatTimestamp()} ---\n`, 'utf8');
}
