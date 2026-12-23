import { Logger, ValidationPipe } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { setDefaultResultOrder } from 'node:dns'
import { AppModule } from './app.module.js'
import { auditRequestContextMiddleware } from './common/audit-request-context.js'
import type { AppConfig } from './config/configuration.js'

async function bootstrap() {
  setDefaultResultOrder('ipv4first')
  const app = await NestFactory.create<NestExpressApplication>(AppModule)
  const config = app.get(ConfigService).getOrThrow<AppConfig>('app')

  app.set('trust proxy', 1)
  app.use(auditRequestContextMiddleware)

  app.setGlobalPrefix(config.apiPrefix)
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  )
  app.enableCors({
    origin: config.corsOrigins,
    credentials: true,
  })
  app.enableShutdownHooks()

  await app.listen(config.port, '0.0.0.0')
  new Logger('Bootstrap').log(`VMS API listening on port ${config.port} (${config.env})`)
}

await bootstrap()
