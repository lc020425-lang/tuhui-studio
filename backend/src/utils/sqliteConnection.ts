/** Keep concurrent SQLite writes out of the same query engine's connection pool.
 * Independent clients/processes still coordinate through the database writer lock.
 * In Prisma 5's Linux engine, a competing pooled BEGIN can starve an active
 * transaction until the busy timeout; one connection queues it before BEGIN.
 */
export function sqliteDatasourceUrl(databaseUrl: string | undefined): string | undefined {
  if (!databaseUrl?.startsWith('file:')) return databaseUrl;
  const separator = databaseUrl.indexOf('?');
  const file = separator < 0 ? databaseUrl : databaseUrl.slice(0, separator);
  const options = new URLSearchParams(separator < 0 ? '' : databaseUrl.slice(separator + 1));
  options.set('connection_limit', '1');
  return `${file}?${options}`;
}
