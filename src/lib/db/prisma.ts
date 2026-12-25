import { PrismaClient } from '@/generated/prisma'
import { databaseUrl } from './connection'

const prismaClientSingleton = () => {
  return new PrismaClient({ datasourceUrl: databaseUrl(process.env.DATABASE_URL) })
}

declare global {
  var prismaGlobal: undefined | ReturnType<typeof prismaClientSingleton>
}

const prisma = globalThis.prismaGlobal ?? prismaClientSingleton()

export default prisma

if (process.env.NODE_ENV !== 'production') globalThis.prismaGlobal = prisma
