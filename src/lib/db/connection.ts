/**
 * The address Prisma connects to. For a Neon host it always checks the server's certificate and name: Prisma's engine
 * does so only with `sslaccept=strict`, and takes `sslmode=verify-full` without checking either. Other hosts are unchanged.
 */
export function databaseUrl(value: string | undefined): string | undefined {
  // Not `new URL`: its error holds the whole address, password included.
  const url = value ? URL.parse(value) : null;
  if (!url || !/\.neon\.tech$/i.test(url.hostname)) return value;
  url.searchParams.set("sslmode", "require");
  url.searchParams.set("sslaccept", "strict");
  // A sleeping Neon database can take longer to wake than Prisma's 5 seconds.
  if (!url.searchParams.has("connect_timeout")) url.searchParams.set("connect_timeout", "15");
  return url.href;
}
