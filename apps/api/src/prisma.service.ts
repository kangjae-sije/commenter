import { Injectable, type OnModuleDestroy } from '@nestjs/common'
import { PrismaPg } from '@prisma/adapter-pg'
import { Config } from './config.ts'
import { PrismaClient } from './generated/prisma/client.ts'

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: Config) {
    super({ adapter: new PrismaPg({ connectionString: config.databaseUrl }) })
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect()
  }
}
