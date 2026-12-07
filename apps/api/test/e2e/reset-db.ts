import { execFileSync } from 'node:child_process'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../../src/generated/prisma/client.ts'
import { TEST_DATABASE_URL } from './env.ts'

/**
 * 실행마다 테스트 DB를 마이그레이션하고(없으면 만든다) 테스트가 쓴 행을 비운다.
 * prisma migrate reset 대신 deploy + TRUNCATE: 이름이 _test로 끝나는 테스트 전용 DB만 건드린다.
 */
export default async function setup(): Promise<void> {
  if (!new URL(TEST_DATABASE_URL).pathname.endsWith('_test')) throw new Error('TEST_DATABASE_URL must point at a *_test database')
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL }, stdio: 'pipe' })
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: TEST_DATABASE_URL }) })
  try {
    await prisma.$executeRawUnsafe('TRUNCATE "Project", "User" CASCADE')
  } finally {
    await prisma.$disconnect()
  }
}
