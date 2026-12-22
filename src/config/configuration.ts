/**
 * Typed application configuration, read from environment variables only.
 * Nothing here has a secret default value.
 */
export interface AppConfig {
  env: string
  port: number
  apiPrefix: string
  logLevel: string
  databaseUrl: string
  corsOrigins: string[]
  cookieSecret?: string
  accessTokenTtl: string
  refreshTokenTtl: string
  campusTimezone: string
}

export default (): { app: AppConfig } => ({
  app: {
    env: process.env.NODE_ENV ?? 'development',
    port: Number(process.env.PORT ?? 3000),
    apiPrefix: process.env.API_PREFIX ?? 'api',
    logLevel: process.env.LOG_LEVEL ?? 'info',
    databaseUrl: process.env.DATABASE_URL ?? '',
    corsOrigins: (process.env.CORS_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    cookieSecret: process.env.COOKIE_SECRET,
    accessTokenTtl: process.env.ACCESS_TOKEN_TTL ?? '15m',
    refreshTokenTtl: process.env.REFRESH_TOKEN_TTL ?? '7d',
    campusTimezone: process.env.CAMPUS_TIMEZONE ?? 'Asia/Kolkata',
  },
})
