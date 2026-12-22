import { Controller, Get, HttpStatus, Res } from '@nestjs/common'
import type { Response } from 'express'
import { PrismaService } from '../prisma/prisma.service.js'

@Controller('health')
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  /** Liveness: the process is up. */
  @Get()
  live() {
    return { status: 'ok', timestamp: new Date().toISOString() }
  }

  /** Readiness: the process can reach PostgreSQL. */
  @Get('ready')
  async ready(@Res() response: Response) {
    const databaseHealthy = await this.prisma.isHealthy()
    const status = databaseHealthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE

    return response.status(status).json({
      status: databaseHealthy ? 'ready' : 'not-ready',
      dependencies: { database: databaseHealthy ? 'up' : 'down' },
      timestamp: new Date().toISOString(),
    })
  }
}
