/**
 * The address Prisma connects to. For a Neon host it always checks the server's certificate and name, which
 * `sslaccept=strict` makes Prisma do. Other hosts are unchanged.
 */
export function databaseUrl(value: string | undefined): string | undefined {
  // Not `new URL`: its error holds the whole address, password included.
  const url = value ? URL.parse(value) : null;
  // Prisma prefers a host given as a parameter.
  if (!url || ![url.hostname, ...url.searchParams.getAll("host")].some((host) => /\.neon\.tech\.?$/i.test(host))) return value;
  url.searchParams.set("sslmode", "require");
  url.searchParams.set("sslaccept", "strict");
  // A sleeping Neon database can take longer to wake than Prisma's 5 seconds. A query waits for its connection for
  // pool_timeout, 10 seconds by default, so that has to be the longer one.
  for (const [name, seconds] of [["connect_timeout", "15"], ["pool_timeout", "20"]]) {
    if (!url.searchParams.has(name)) url.searchParams.set(name, seconds);
  }
  return url.href;
}
