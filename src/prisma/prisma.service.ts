import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '@prisma/client'

/**
 * Single Prisma client for the application.
 *
 * Prisma 7 connects through a driver adapter, so the connection string is read
 * from DATABASE_URL via ConfigService at construction time. There is no
 * hardcoded credential and no placeholder fallback: the environment validation
 * step has already guaranteed DATABASE_URL is present and well formed.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name)

  constructor(config: ConfigService) {
    const databaseUrl = config.getOrThrow<string>('DATABASE_URL')
    super({ adapter: new PrismaPg({ connectionString: databaseUrl }) })
  }

  async onModuleInit(): Promise<void> {
    await this.$connect()
    // With a driver adapter the connection is established lazily, so verify it
    // instead of assuming success and logging something misleading.
    const reachable = await this.isHealthy()
    if (reachable) {
      this.logger.log('PostgreSQL connection verified')
    } else {
      this.logger.warn('PostgreSQL is not reachable yet - /health/ready will report down')
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect()
  }

  /** Used by the readiness endpoint. */
  async isHealthy(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`
      return true
    } catch (error) {
      this.logger.error('Database health check failed', error instanceof Error ? error.stack : undefined)
      return false
    }
  }
}
