import { PrismaClient } from '@/generated/prisma'
import { databaseUrl } from './connection'

const newClient = () => new PrismaClient({ datasourceUrl: databaseUrl(process.env.DATABASE_URL) })

declare global {
  var prismaGlobal: undefined | PrismaClient
}

// Kept on globalThis, so that a process has one client also when this module is loaded again (hot reload).
let prisma = (globalThis.prismaGlobal ??= newClient())

// Exported by name, not by value: everyone who imports it sees the new client after a replacement.
export { prisma as default }

/**
 * Replaces a client whose connection the server closed: Prisma would go on using that connection for up to 15 seconds.
 * Queries that still run on the old client can finish, and nobody waits for them.
 */
export function replaceClient(broken: PrismaClient) {
  if (globalThis.prismaGlobal === broken) {
    globalThis.prismaGlobal = newClient()
    void broken.$disconnect().catch(() => {})
  }
  prisma = globalThis.prismaGlobal!
}
